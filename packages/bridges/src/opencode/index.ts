import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginCommandSpec, LoginFlowHandle, LoginStartOptions, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { AcpClient, openAcpSession } from "../acp/client.js";
import { childEnv, ensureDir, PROVIDER_PROBES, probeProviderApiKey, probeProviderModelsEndpoint, runCommand, spawnLogin, type ProbeResult, type ProviderProbeDetail } from "../util.js";
export { probeProviderModelsEndpoint, type ProbeResult };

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

const SECRET_LIKE_LABEL_RE = /^(?:sk-|nvapi-|gh[pousr]_|xox[baprs]-|bearer\s)/i;

/**
 * Extracts a safe display account label (e.g. OAuth email) from an `opencode
 * auth list --format json` provider entry, preferring `method === "oauth"`
 * connection labels and falling back to `entry.name`.
 */
export function extractOpencodeConnectionLabel(entry: {
  name?: unknown;
  connections?: unknown;
}): string | undefined {
  const fallback = typeof entry?.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
  const conns = Array.isArray(entry?.connections) ? entry.connections : [];
  const safeLabel = (c: any): string | undefined => {
    if (typeof c?.label !== "string") return undefined;
    const trimmed = c.label.trim();
    if (!trimmed || SECRET_LIKE_LABEL_RE.test(trimmed)) return undefined;
    return trimmed;
  };
  const oauthLabel = conns
    .filter((c: any) => typeof c?.method === "string" && c.method.toLowerCase() === "oauth")
    .map(safeLabel)
    .find(Boolean);
  if (oauthLabel) return oauthLabel;
  const anyLabel = conns.map(safeLabel).find(Boolean);
  return anyLabel ?? fallback;
}

/** Validate an optional CLI login argument (target/method) to prevent flag injection. */
function validateLoginArg(raw: string, field: "target" | "method"): string {
  if (raw.includes("\0")) throw new Error(`Invalid login ${field}: must not contain null bytes`);
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`Invalid login ${field}: must not be empty`);
  if (trimmed.length > 200) throw new Error(`Invalid login ${field}: must be at most 200 characters`);
  if (trimmed.startsWith("-")) throw new Error(`Invalid login ${field}: must not start with '-'`);
  return trimmed;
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
      { id: "oauth_cli", label: "OAuth / Provider Login", kind: "oauth_cli", interactivePty: true },
      { id: "api_key", label: "API Key (env)", kind: "api_key", envVarOptions: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY"] },
    ];
  }
  loginCommandSpec(profile: ProfileRecord, opts?: LoginStartOptions): LoginCommandSpec {
    const args = ["--standalone", "auth", "login"];
    if (opts?.method !== undefined) args.push("--method", validateLoginArg(opts.method, "method"));
    if (opts?.target !== undefined) args.push(validateLoginArg(opts.target, "target"));
    return {
      command: "opencode",
      args,
      env: opencodeEnv(profile, {}),
      cwd: profile.credentialDir,
    };
  }
  startLogin(profile: ProfileRecord, opts?: LoginStartOptions): LoginFlowHandle {
    const spec = this.loginCommandSpec(profile, opts);
    return spawnLogin(spec.command, spec.args, { env: spec.env, cwd: spec.cwd });
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    const env = opencodeEnv(profile, resolvedSecrets);
    await ensureOpencodeDirs(profile);
    const modelsRes = await runCommand("opencode", ["--standalone", "models"], { env, timeoutMs: 60_000 });
    const allModels = modelsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("Error") && !l.startsWith("Usage"))
      .map((id) => ({ id, label: id }));
    const authRes = await runCommand("opencode", ["--standalone", "auth", "list", "--format", "json"], { env, timeoutMs: 30_000 });
    try { seedOpencodeWebSearchIfUnset(opencodeDbPath(profile)); } catch { /* best-effort seeding */ }

    const candidatesFor = (envVar: string): string[] => {
      const prefixes = PROVIDER_PROBES[envVar]?.modelPrefixes ?? [];
      const out: string[] = [];
      if (profile.defaultModel && prefixes.some((p) => profile.defaultModel!.toLowerCase().startsWith(`${p}/`))) {
        out.push(profile.defaultModel);
      }
      for (const m of allModels) {
        if (prefixes.some((p) => m.id.toLowerCase().startsWith(`${p}/`))) out.push(m.id);
        if (out.length >= 6) break;
      }
      return out;
    };

    // Verify every resolvable provider key in parallel; keys are never logged.
    const probeEntries = Object.entries(resolvedSecrets).filter(([k, v]) => v.length > 0 && PROVIDER_PROBES[k]);
    const useDetailedProbe = this.probeImpl === probeProviderModelsEndpoint;
    const probeResults = await Promise.all(
      probeEntries.map(async ([k, v]) => {
        const modelCandidates = candidatesFor(k);
        if (useDetailedProbe) {
          const detail = await probeProviderApiKey(k, v, { modelCandidates });
          return [k, detail.ok, detail] as const;
        }
        const ok = await this.probeImpl(k, v, fetch, modelCandidates);
        const detail: ProviderProbeDetail = { ok };
        return [k, ok, detail] as const;
      }),
    );
    const probes = new Map<string, ProbeResult>(probeResults.map(([k, ok]) => [k, ok]));
    const rejectedMessages: string[] = [];

    const rejectedPrefixes = new Set<string>();
    const workingPrefixes = new Set<string>();
    for (const [envVar, result, detail] of probeResults) {
      const prefixes = PROVIDER_PROBES[envVar]!.modelPrefixes;
      if (result === false) {
        for (const p of prefixes) rejectedPrefixes.add(p);
        const statusPart = detail.status ? ` (HTTP ${detail.status})` : "";
        rejectedMessages.push(`${envVar} rejected${statusPart}${detail.detail ? `: ${detail.detail}` : ""}`);
      } else {
        for (const p of prefixes) workingPrefixes.add(p); // true or null → fail open
      }
    }

    // opencode auth list: provider entries with live connections.
    // `connectedNames === null` means the auth state was unreadable → fail open.
    let connectedNames: Set<string> | null = null;
    const withConnections: Array<{ name: string; id?: string; label: string }> = [];
    try {
      const parsed = JSON.parse(authRes.stdout);
      if (Array.isArray(parsed)) {
        connectedNames = new Set();
        for (const e of parsed) {
          if (Array.isArray(e?.connections) && e.connections.length > 0 && typeof e.name === "string" && e.name) {
            const label = extractOpencodeConnectionLabel(e) ?? e.name;
            const id = typeof e.id === "string" && e.id.trim() ? e.id.trim() : undefined;
            withConnections.push({ name: e.name, ...(id ? { id } : {}), label });
            connectedNames.add(e.name.toLowerCase());
            if (id) connectedNames.add(id.toLowerCase());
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
    const isRejectedConn = (conn: { name: string; id?: string }) =>
      rejectedPrefixes.has(conn.name.toLowerCase()) ||
      (conn.id ? rejectedPrefixes.has(conn.id.toLowerCase()) : false);
    const workingConnections = withConnections.filter((conn) => !isRejectedConn(conn));
    const anySecretWorking = Object.entries(resolvedSecrets).some(([k, v]) => v.length > 0 && probes.get(k) !== false);
    const authenticated = workingConnections.length > 0 || anySecretWorking;
    // Prefer the OAuth connection label (e.g. email) on the first working connection.
    const accountLabel = workingConnections[0]?.label;
    const error =
      modelsRes.code !== 0 && allModels.length === 0
        ? (modelsRes.stderr.trim() || `opencode models failed (exit ${modelsRes.code})`)
        : !authenticated && rejectedMessages.length > 0
          ? rejectedMessages.join("; ")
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
