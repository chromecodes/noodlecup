import { join } from "node:path";
import type { AuthMethodSpec, HarnessBridge, HarnessSession, LoginFlowHandle, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { AcpClient, openAcpSession } from "../acp/client.js";
import { childEnv, ensureDir, runCommand, spawnLogin } from "../util.js";

/**
 * Antigravity (`agy acp --stdio --process-per-session`).
 * Quirk (agy 1.6.1, verified live): `--gemini-dir`/`--app-data-dir` are only
 * accepted by `agy acp`; `agy models|login|usage` reject them. Sessions are
 * therefore isolated per profile, while discover/login operate on the
 * ambient account — documented in docs/architecture-decisions.md.
 */
export function antigravityDirs(profile: ProfileRecord) {
  return {
    geminiDir: join(profile.credentialDir, "gemini"),
    appDataDir: join(profile.credentialDir, "app-data"),
  };
}

export class AntigravityBridge implements HarnessBridge {
  readonly harnessId = "antigravity" as const;
  readonly displayName = "Antigravity";
  authMethods(): AuthMethodSpec[] {
    return [{ id: "oauth_cli", label: "OAuth Sign-in (Google)", kind: "oauth_cli", supportsNoBrowser: true }];
  }
  startLogin(profile: ProfileRecord, opts?: { noBrowser?: boolean }): LoginFlowHandle {
    const args = ["login", ...(opts?.noBrowser ? ["--no-browser"] : [])];
    return spawnLogin("agy", args, { env: childEnv(profile, {}), cwd: profile.credentialDir });
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    const env = childEnv(profile, resolvedSecrets);
    const [modelsRes, statusRes, usageRes] = await Promise.all([
      runCommand("agy", ["models"], { env, timeoutMs: 30_000 }),
      runCommand("agy", ["login", "--status"], { env, timeoutMs: 30_000 }),
      runCommand("agy", ["usage", "--json"], { env, timeoutMs: 30_000 }),
    ]);
    const models = modelsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      .filter((l) => !l.startsWith("Fetching") && !l.startsWith("Usage"))
      .map((l) => {
        const [id, ...rest] = l.split("\t");
        if (rest.length) return { id: (id ?? l).trim(), label: rest.join("\t").trim() };
        const parts = l.split(/\s+/);
        return { id: parts[0] ?? l, label: parts.slice(1).join(" ") || (parts[0] ?? l) };
      }).filter((m) => m.id && !m.id.startsWith("-"));
    const authenticated = statusRes.code === 0 && /signed in/i.test(statusRes.stdout + statusRes.stderr);
    let accountLabel: string | undefined;
    const m = (statusRes.stdout + statusRes.stderr).match(/signed in as\s+(\S+)/i);
    if (m?.[1]) accountLabel = m[1];
    let quota: ProfileDiscovery["quota"] = null;
    try {
      const parsed = JSON.parse(usageRes.stdout);
      const buckets = parsed?.command?.data?.groups?.[0]?.buckets ?? [];
      const weekly = buckets.find((b: any) => String(b.id).includes("weekly")) ?? buckets[0];
      if (weekly && typeof weekly.remaining_fraction === "number") {
        quota = {
          usedPct: Math.round((1 - weekly.remaining_fraction) * 1000) / 10,
          ...(weekly.reset_time ? { resetsAt: String(weekly.reset_time) } : {}),
          ...(weekly.description ? { summary: String(weekly.description) } : {}),
        };
      }
    } catch { quota = null; }
    return { authenticated, ...(accountLabel ? { accountLabel } : {}), models, quota };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    const { geminiDir, appDataDir } = antigravityDirs(opts.profile);
    await ensureDir(geminiDir); await ensureDir(appDataDir);
    // Live quirk (agy 1.6.1): `--app-data-dir` must NOT be absolute
    // ("language server failed to start: must not be absolute: ...").
    // A relative name is resolved under the gemini dir (gemini/app-data),
    // so per-profile isolation comes from --gemini-dir. Process cwd is the
    // profile dir; the ACP session cwd remains the project cwd.
    void appDataDir;
    const args = ["acp", "--stdio", "--process-per-session", "--gemini-dir", geminiDir, "--app-data-dir", "app-data"];
    if (opts.permissionMode === "auto") args.push("--dangerously-skip-permissions");
    const client = AcpClient.spawn("agy", args, { env: childEnv(opts.profile, opts.resolvedSecrets), cwd: opts.profile.credentialDir });
    return openAcpSession(client, opts);
  }
}
