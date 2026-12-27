import { join } from "node:path";
import { lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginFlowHandle, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { AcpClient, openAcpSession } from "../acp/client.js";
import { childEnv, ensureDir, runCommand, spawnLogin, type RunResult } from "../util.js";

/**
 * Antigravity (`agy acp --stdio --process-per-session`).
 *
 * Auth isolation (agy 1.6.1, verified live): agy stores its OAuth token in
 * the OS keyring by default, which is per-USER, not per-directory. `--gemini-dir`
 * only isolates files (conversations, config) — every profile would still
 * authenticate as the ambient account. Isolation therefore requires BOTH:
 *
 *   1. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` — makes agy read/write the token
 *      as a file under the gemini dir instead of the keyring, and keeps
 *      plugin secrets under the profile's isolated config dir.
 *   2. A per-profile HOME ("slot home"): an otherwise empty home directory
 *      whose `.gemini` entry points at the profile's own gemini dir, with
 *      isolated XDG config/data/state/cache dirs. We deliberately do NOT
 *      mirror the real home: symlinking `~/.config`, `~/.local`, `~/.cache`,
 *      `~/.ssh`, `~/.aws`, `~/.noodlecup`, etc. would leak plugin secrets and
 *      other credentials across concurrently running profiles.
 *
 * `--gemini-dir`/`--app-data-dir` are only accepted by `agy acp`; login and
 * discovery rely on the slot-home env above. Consequence: a profile starts
 * signed OUT even if the ambient CLI login exists — each profile must log in
 * once through its own flow (`agy login` writes the file token into the
 * profile's gemini dir).
 */
export function antigravityDirs(profile: ProfileRecord) {
  const geminiDir = join(profile.credentialDir, "gemini");
  return {
    geminiDir,
    // agy resolves relative `--app-data-dir antigravity-cli` under --gemini-dir.
    // ACP reads <appDataDir>/antigravity-oauth-token(-unified), which is the
    // same directory `agy login` writes its token files into. Using a
    // different app-data dir (e.g. `app-data`) leaves ACP unable to see the
    // profile's login and makes session/new fail with "Authentication
    // required".
    appDataDir: join(geminiDir, "antigravity-cli"),
  };
}

function hasEntry(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

function linkGeminiDir(slotHome: string, geminiDir: string): void {
  const geminiLink = join(slotHome, ".gemini");
  try {
    if (realpathSync(geminiLink) === realpathSync(geminiDir)) return;
  } catch { /* missing or dangling; recreate below */ }
  if (hasEntry(geminiLink)) {
    try {
      if (!lstatSync(geminiLink).isSymbolicLink()) return; // never clobber a real dir
      unlinkSync(geminiLink);
    } catch { return; }
  }
  try {
    if (process.platform === "win32") symlinkSync(geminiDir, geminiLink, "junction");
    else symlinkSync(geminiDir, geminiLink);
  } catch { /* best-effort */ }
}

/**
 * Builds (idempotently) and returns the profile's slot home. It contains only
 * profile-owned state: isolated `.config`, `.local`, `.cache` dirs and a
 * `.gemini` link to the profile's gemini dir. Any legacy symlinks to the real
 * home (from the earlier mirror-the-home layout) are removed so credentials
 * never bleed between profiles.
 */
export function agySlotHome(profile: ProfileRecord): string {
  const { geminiDir } = antigravityDirs(profile);
  const slotHome = join(profile.credentialDir, "home");
  mkdirSync(slotHome, { recursive: true, mode: 0o700 });
  mkdirSync(geminiDir, { recursive: true, mode: 0o700 });
  let entries: string[] = [];
  try { entries = readdirSync(slotHome); } catch { /* unreadable slot: stay minimal */ }
  for (const name of entries) {
    if (name === ".gemini") continue; // handled by linkGeminiDir below
    const p = join(slotHome, name);
    try {
      if (lstatSync(p).isSymbolicLink()) unlinkSync(p);
    } catch { /* raced; best-effort */ }
  }
  for (const rel of [".config", ".local/share", ".local/state", ".cache"]) {
    mkdirSync(join(slotHome, rel), { recursive: true, mode: 0o700 });
  }
  linkGeminiDir(slotHome, geminiDir);
  return slotHome;
}

/**
 * Child-process env for every agy invocation of a profile: secret isolation
 * (childEnv) plus auth isolation (slot HOME, file token storage, isolated XDG).
 */
export function agyEnv(profile: ProfileRecord, resolvedSecrets: Record<string, string>, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const slotHome = agySlotHome(profile);
  const env: NodeJS.ProcessEnv = {
    ...childEnv(profile, resolvedSecrets, extra),
    HOME: slotHome,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    XDG_CONFIG_HOME: join(slotHome, ".config"),
    XDG_DATA_HOME: join(slotHome, ".local", "share"),
    XDG_STATE_HOME: join(slotHome, ".local", "state"),
    XDG_CACHE_HOME: join(slotHome, ".cache"),
  };
  if (process.platform === "win32") {
    env.USERPROFILE = slotHome;
    env.APPDATA = join(slotHome, "AppData", "Roaming");
    env.LOCALAPPDATA = join(slotHome, "AppData", "Local");
  }
  return env;
}

function firstErrorLine(...results: RunResult[]): string | undefined {
  for (const res of results) {
    for (const raw of `${res.stderr}\n${res.stdout}`.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (/^Error:/i.test(line) || /Eligibility check failed/i.test(line) || /\bnot signed in\b/i.test(line)) {
        return line;
      }
    }
  }
  return undefined;
}

export class AntigravityBridge implements HarnessBridge {
  readonly harnessId = "antigravity" as const;
  readonly displayName = "Antigravity";
  capabilities(): HarnessCapabilities {
    return {
      // agy 1.6.1 ACP (verified via binary inspection): no compaction_update
      // session updates or client compaction capability echo are emitted, and
      // no advertised /compact command exists in its ACP surface — manual
      // compaction is NOT declared until live probing proves otherwise.
      manualCompaction: false,
      // No context-window fill metadata observed in agy session/update payloads.
      contextUsage: false,
      fork: false,
      editMessage: false,
    };
  }
  authMethods(): AuthMethodSpec[] {
    return [{ id: "oauth_cli", label: "OAuth Sign-in (Google)", kind: "oauth_cli", supportsNoBrowser: true }];
  }
  startLogin(profile: ProfileRecord, opts?: { noBrowser?: boolean }): LoginFlowHandle {
    const args = ["login", ...(opts?.noBrowser ? ["--no-browser"] : [])];
    // Slot HOME + file token storage: the OAuth result lands in the profile's
    // gemini dir, never in the ambient keyring or ~/.gemini.
    const env = agyEnv(profile, {});
    return spawnLogin("agy", args, { env, cwd: env.HOME! });
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    const env = agyEnv(profile, resolvedSecrets);
    const [modelsRes, statusRes, usageRes] = await Promise.all([
      runCommand("agy", ["models"], { env, timeoutMs: 30_000 }),
      runCommand("agy", ["login", "--status"], { env, timeoutMs: 30_000 }),
      runCommand("agy", ["usage", "--json"], { env, timeoutMs: 30_000 }),
    ]);
    const models = modelsRes.code === 0
      ? modelsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        .filter((l) => !l.startsWith("Fetching") && !l.startsWith("Usage") && !/^Error:/i.test(l))
        .map((l) => {
          const [id, ...rest] = l.split("\t");
          if (rest.length) return { id: (id ?? l).trim(), label: rest.join("\t").trim() };
          const parts = l.split(/\s+/);
          return { id: parts[0] ?? l, label: parts.slice(1).join(" ") || (parts[0] ?? l) };
        }).filter((m) => m.id && !m.id.startsWith("-"))
      : [];
    const statusText = `${statusRes.stdout}\n${statusRes.stderr}`;
    // `agy login --status` exits 0 only when signed in; guard the text match
    // against "not signed in" (which contains "signed in").
    const authenticated = statusRes.code === 0 && /^\s*Signed in\b/im.test(statusText);
    let accountLabel: string | undefined;
    const m = statusText.match(/signed in as\s+(\S+)/i);
    if (m?.[1]) accountLabel = m[1];
    // Signed in is not the same as usable: Google can reject the account
    // (e.g. "Eligibility check failed") even though login --status says OK.
    let error: string | undefined;
    if (!authenticated) {
      error = firstErrorLine(statusRes, modelsRes, usageRes) ?? "not signed in; run 'agy login' to sign in";
    } else if (modelsRes.code !== 0 || models.length === 0) {
      error = firstErrorLine(modelsRes, usageRes, statusRes)
        ?? (modelsRes.code !== 0 ? `agy models exited with code ${modelsRes.code}` : "agy returned no available models");
    }
    let quota: ProfileDiscovery["quota"] = null;
    if (usageRes.code === 0) {
      try {
        const parsed = JSON.parse(usageRes.stdout);
        const groups: any[] = Array.isArray(parsed?.command?.data?.groups)
          ? parsed.command.data.groups
          : [];
        const rawBuckets: Array<{ bucket: any; groupName?: string }> = [];
        for (const group of groups) {
          const groupName = typeof group?.name === "string" && group.name.trim() ? group.name.trim() : undefined;
          if (Array.isArray(group?.buckets)) {
            for (const bucket of group.buckets) {
              rawBuckets.push({ bucket, ...(groupName ? { groupName } : {}) });
            }
          }
        }
        const readBucketLabel = (b: any): string | undefined => {
          if (typeof b?.name === "string" && b.name.trim()) return b.name.trim();
          if (typeof b?.label === "string" && b.label.trim()) return b.label.trim();
          return undefined;
        };
        const readBucketWindow = (b: any): string | undefined =>
          typeof b?.window === "string" && b.window.trim() ? b.window.trim() : undefined;
        const seenKeys = new Set<string>();
        const dedupedBuckets = rawBuckets.filter(({ bucket: b, groupName }) => {
          if (!b || typeof b.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) {
            return false;
          }
          const key = [
            groupName ? groupName.toLowerCase() : "",
            typeof b.id === "string" ? b.id.trim().toLowerCase() : "",
            (readBucketWindow(b) ?? "").toLowerCase(),
            (readBucketLabel(b) ?? "").toLowerCase(),
            b.reset_time ? String(b.reset_time).trim() : "",
            Math.round(Math.min(1, Math.max(0, b.remaining_fraction)) * 10000),
          ].join("|");
          if (seenKeys.has(key)) return false;
          seenKeys.add(key);
          return true;
        });
        const toUsedPct = (fraction: number) =>
          Math.round((1 - Math.min(1, Math.max(0, fraction))) * 1000) / 10;
        const windows = dedupedBuckets.map(({ bucket: b, groupName }, index: number) => {
          const label = readBucketLabel(b);
          const windowName = readBucketWindow(b);
          return {
            id: typeof b.id === "string" && b.id.trim() ? b.id.trim() : `window-${index}`,
            ...(label ? { label } : {}),
            ...(windowName ? { window: windowName } : {}),
            ...(groupName ? { group: groupName } : {}),
            usedPct: toUsedPct(b.remaining_fraction),
            ...(b.reset_time ? { resetsAt: String(b.reset_time) } : {}),
            ...(b.description ? { summary: String(b.description) } : {}),
          };
        });
        const isWeeklyBucket = ({ bucket: b }: { bucket: any }) => {
          const explicit = readBucketWindow(b)?.toLowerCase();
          if (explicit) return explicit === "weekly" || explicit === "week";
          return /(?:^|[^a-z0-9])(week|weekly|7d|7[-_ ]?day)(?:$|[^a-z0-9])/i.test(
            [b?.id, readBucketLabel(b), b?.description].filter((v) => typeof v === "string").join(" "),
          );
        };
        const weekly = dedupedBuckets.find(isWeeklyBucket)?.bucket ?? dedupedBuckets[0]?.bucket;
        if (weekly) {
          quota = {
            usedPct: toUsedPct(weekly.remaining_fraction),
            ...(weekly.reset_time ? { resetsAt: String(weekly.reset_time) } : {}),
            ...(weekly.description ? { summary: String(weekly.description) } : {}),
            ...(windows.length > 0 ? { windows } : {}),
          };
        }
      } catch { quota = null; }
    }
    return {
      authenticated,
      ...(accountLabel ? { accountLabel } : {}),
      models,
      quota,
      ...(error ? { error } : {}),
    };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    const { geminiDir, appDataDir } = antigravityDirs(opts.profile);
    await ensureDir(geminiDir); await ensureDir(appDataDir);
    // Live quirk (agy 1.6.1): `--app-data-dir` must NOT be absolute
    // ("language server failed to start: must not be absolute: ...").
    // A relative name is resolved under the gemini dir. Keep it at the CLI's
    // default `antigravity-cli`: agy login writes its OAuth token into
    // <geminiDir>/antigravity-cli, and `agy acp` reads the token from
    // <appDataDir>; any other app-data dir breaks ACP authentication.
    // Per-profile isolation comes from --gemini-dir + the slot-home env
    // (file token storage). Process cwd is the slot home; the ACP session
    // cwd remains the project cwd.
    const env = agyEnv(opts.profile, opts.resolvedSecrets);
    const args = ["acp", "--stdio", "--process-per-session", "--gemini-dir", geminiDir, "--app-data-dir", "antigravity-cli"];
    if (opts.permissionMode === "auto") args.push("--dangerously-skip-permissions");
    const client = AcpClient.spawn("agy", args, { env, cwd: env.HOME! });
    try {
      return await openAcpSession(client, opts);
    } catch (e) {
      try { await client.close(); } catch { /* best-effort */ }
      const msg = e instanceof Error ? e.message : String(e);
      if (/\bAuthentication required\b|\bnot signed in\b|\bEligibility check failed\b/i.test(msg)) {
        throw new Error(`Antigravity profile "${opts.profile.name}" is not authenticated: ${msg}`);
      }
      throw e;
    }
  }
}
