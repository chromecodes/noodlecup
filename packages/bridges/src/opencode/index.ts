import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginFlowHandle, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { AcpClient, openAcpSession } from "../acp/client.js";
import { childEnv, ensureDir, runCommand, spawnLogin } from "../util.js";

/** Per-profile XDG homes under <credentialDir>/xdg/*. Verified live: distinct
 * data/config/state/cache trees and separate opencode.db/auth state per profile. */
export function opencodeEnv(profile: ProfileRecord, resolvedSecrets: Record<string, string>): NodeJS.ProcessEnv {
  const base = join(profile.credentialDir, "xdg");
  return childEnv(profile, resolvedSecrets, {
    XDG_DATA_HOME: join(base, "data"),
    XDG_CONFIG_HOME: join(base, "config"),
    XDG_STATE_HOME: join(base, "state"),
    XDG_CACHE_HOME: join(base, "cache"),
  });
}

export async function ensureOpencodeDirs(profile: ProfileRecord): Promise<void> {
  const base = join(profile.credentialDir, "xdg");
  for (const d of ["data", "config", "state", "cache"]) await ensureDir(join(base, d));
}

/** Path to the isolated OpenCode SQLite database for a profile. */
export function opencodeDbPath(profile: ProfileRecord): string {
  return join(profile.credentialDir, "xdg", "data", "opencode", "opencode.db");
}

/**
 * Seed OpenCode's non-secret `kv["websearch:provider"]` preference ("random")
 * when the isolated DB already has a `kv` table and the key is missing.
 * Only touches the `kv` table: never reads or copies `credential`, `account`,
 * or `control_account`. Best-effort and never throws.
 */
export function seedOpencodeWebSearchIfUnset(dbPath: string, defaultValue = "random"): boolean {
  if (typeof dbPath !== "string" || dbPath.trim().length === 0) return false;
  if (!existsSync(dbPath)) return false;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath);
    const hasKv = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get();
    if (!hasKv) return false;
    const existing = db.prepare("SELECT 1 AS present FROM kv WHERE key = ?").get("websearch:provider");
    if (existing) return false;

    const columns = new Set(
      (db.prepare("PRAGMA table_info(kv)").all() as Array<{ name?: unknown }>).map((row) =>
        String(row?.name ?? "").toLowerCase(),
      ),
    );
    const value = JSON.stringify(defaultValue) ?? '"random"';
    const now = Date.now();
    const names = ["key", "value"];
    const params: Array<string | number> = ["websearch:provider", value];
    if (columns.has("time_created")) {
      names.push("time_created");
      params.push(now);
    }
    if (columns.has("time_updated")) {
      names.push("time_updated");
      params.push(now);
    }
    const placeholders = names.map(() => "?").join(", ");
    const result = db.prepare(`INSERT OR IGNORE INTO kv (${names.join(", ")}) VALUES (${placeholders})`).run(...params);
    return Number(result.changes) > 0;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      /* best-effort close */
    }
  }
}

/** Probe outcome for a provider key: works / definitely rejected / inconclusive. */
export type ProbeResult = boolean | null;

interface ProviderProbeSpec {
  /** Models-list endpoint used to verify the key. */
  url: string;
  /** Request headers carrying the key (never logged or echoed). */
  headers?: (apiKey: string) => Record<string, string>;
  /** True when the key travels in the query string instead of a header (Google AI style). */
  keyInQuery?: boolean;
  /** opencode model-id prefixes owned by this provider (id.split("/")[0]). */
  modelPrefixes: string[];
}

/** Data table: known provider API-key env vars → how to probe them. */
const PROVIDER_PROBES: Record<string, ProviderProbeSpec> = {
  ANTHROPIC_API_KEY: {
    url: "https://api.anthropic.com/v1/models",
    headers: (apiKey) => ({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
    modelPrefixes: ["anthropic"],
  },
  OPENAI_API_KEY: {
    url: "https://api.openai.com/v1/models",
    headers: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
    modelPrefixes: ["openai"],
  },
  NVIDIA_API_KEY: {
    url: "https://integrate.api.nvidia.com/v1/models",
    headers: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
    modelPrefixes: ["nvidia"],
  },
  GEMINI_API_KEY: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    keyInQuery: true,
    modelPrefixes: ["google", "gemini"],
  },
  GOOGLE_API_KEY: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    keyInQuery: true,
    modelPrefixes: ["google", "gemini"],
  },
};

/**
 * Verifies a provider API key against its models endpoint (4s timeout).
 * - `true`  — HTTP 2xx: the key authenticates.
 * - `false` — HTTP 401/403: definite auth failure, safe to hide the provider's models.
 * - `null`  — network error, timeout, unknown env var, or any other status:
 *             inconclusive. Callers MUST fail open so transient blips never
 *             hide working models.
 * The key itself is never logged, returned, or included in errors.
 */
export async function probeProviderModelsEndpoint(
  envVarName: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeResult> {
  const spec = PROVIDER_PROBES[envVarName];
  if (!spec || !apiKey) return null;
  let url = spec.url;
  const headers: Record<string, string> = spec.headers ? spec.headers(apiKey) : {};
  if (spec.keyInQuery) url += `${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(apiKey)}`;
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(4000) });
    if (res.ok) return true;
    if (res.status === 401 || res.status === 403) return false;
    return null; // 429/5xx etc. — inconclusive, keep the provider
  } catch {
    return null; // network error / timeout — fail open
  }
}

export class OpencodeBridge implements HarnessBridge {
  readonly harnessId = "opencode" as const;
  readonly displayName = "OpenCode";
  /** Injectable key probe (tests/offline runs); defaults to the real HTTP probe. */
  constructor(private readonly probeImpl: typeof probeProviderModelsEndpoint = probeProviderModelsEndpoint) {}
  capabilities(): HarnessCapabilities {
    return {
      // opencode v2.6.4 ACP (verified via bundle inspection): gates
      // compaction_update + `opencode/compaction` _meta notifications behind
      // clientCapabilities.session.compaction and registers a "compact"
      // command, so "/compact" prompts are serviced natively.
      manualCompaction: true,
      // No context-window fill metadata observed in its session/update payloads.
      contextUsage: false,
      // unstable_forkSession exists in its ACP surface but is unprobed here.
      fork: false,
      editMessage: false,
    };
  }
  authMethods(): AuthMethodSpec[] {
    return [
      { id: "oauth_cli", label: "OAuth / Provider Login", kind: "oauth_cli" },
      { id: "api_key", label: "API Key (env)", kind: "api_key", envVarOptions: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY"] },
    ];
  }
  startLogin(profile: ProfileRecord): LoginFlowHandle {
    return spawnLogin("opencode", ["--standalone", "auth", "login"], { env: opencodeEnv(profile, {}), cwd: profile.credentialDir });
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    const env = opencodeEnv(profile, resolvedSecrets);
    await ensureOpencodeDirs(profile);
    const modelsRes = await runCommand("opencode", ["--standalone", "models"], { env, timeoutMs: 60_000 });
    const allModels = modelsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("Error") && !l.startsWith("Usage"))
      .map((id) => ({ id, label: id }));
    const authRes = await runCommand("opencode", ["--standalone", "auth", "list", "--format", "json"], { env, timeoutMs: 30_000 });
    try { seedOpencodeWebSearchIfUnset(opencodeDbPath(profile)); } catch { /* best-effort seeding */ }

    // Verify every resolvable provider key in parallel; keys are never logged.
    const probeEntries = Object.entries(resolvedSecrets).filter(([k, v]) => v.length > 0 && PROVIDER_PROBES[k]);
    const probeResults = await Promise.all(
      probeEntries.map(async ([k, v]) => [k, await this.probeImpl(k, v)] as const),
    );
    const probes = new Map<string, ProbeResult>(probeResults);

    const rejectedPrefixes = new Set<string>();
    const workingPrefixes = new Set<string>();
    for (const [envVar, result] of probes) {
      const prefixes = PROVIDER_PROBES[envVar]!.modelPrefixes;
      if (result === false) for (const p of prefixes) rejectedPrefixes.add(p);
      else for (const p of prefixes) workingPrefixes.add(p); // true or null → fail open
    }

    // opencode auth list: provider entries with live connections.
    // `connectedNames === null` means the auth state was unreadable → fail open.
    let connectedNames: Set<string> | null = null;
    const withConnections: string[] = [];
    try {
      const parsed = JSON.parse(authRes.stdout);
      if (Array.isArray(parsed)) {
        connectedNames = new Set();
        for (const e of parsed) {
          if (Array.isArray(e?.connections) && e.connections.length > 0 && typeof e.name === "string" && e.name) {
            withConnections.push(e.name);
            connectedNames.add(e.name.toLowerCase());
          }
        }
      }
    } catch { /* fall through */ }

    const isFreeModel = (id: string) => id.split("/")[0] === "opencode" || id.endsWith("-free");
    const models = allModels.filter((m) => {
      const prefix = m.id.split("/")[0] ?? "";
      if (rejectedPrefixes.has(prefix)) return false; // definite auth failure → hide
      if (isFreeModel(m.id)) return true; // opencode/* free models need no key
      if (workingPrefixes.has(prefix)) return true; // probed-working (or inconclusive) key
      if (connectedNames === null) return true; // auth state unreadable → fail open
      return connectedNames.has(prefix); // only providers opencode reports as connected
    });

    // A connection or secret only counts when its provider was not definitely rejected.
    const isRejectedName = (name: string) => rejectedPrefixes.has(name.toLowerCase());
    const workingConnections = withConnections.filter((name) => !isRejectedName(name));
    const anySecretWorking = Object.entries(resolvedSecrets).some(([k, v]) => v.length > 0 && probes.get(k) !== false);
    const authenticated = workingConnections.length > 0 || anySecretWorking;
    // Never claim a rejected provider is connected: label only a working connection.
    const accountLabel = workingConnections[0];
    const error =
      modelsRes.code !== 0 && allModels.length === 0
        ? (modelsRes.stderr.trim() || `opencode models failed (exit ${modelsRes.code})`)
        : undefined;
    return { authenticated, ...(accountLabel ? { accountLabel } : {}), models, quota: null, ...(error ? { error } : {}) };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    await ensureOpencodeDirs(opts.profile);
    try { seedOpencodeWebSearchIfUnset(opencodeDbPath(opts.profile)); } catch { /* best-effort seeding */ }
    // NOTE: `opencode acp` (v2.6.4) rejects `--standalone` in any position
    // ("Unrecognized flag"), unlike models/auth where it is accepted. XDG
    // isolation still gives each profile its own opencode.db/auth state.
    // Permission auto-approval is handled by ACP auto-selection in AcpSession.
    const args = ["acp"];
    const client = AcpClient.spawn("opencode", args, { env: opencodeEnv(opts.profile, opts.resolvedSecrets), cwd: opts.cwd });
    return openAcpSession(client, opts);
  }
}
