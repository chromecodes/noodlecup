import { join } from "node:path";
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

export class OpencodeBridge implements HarnessBridge {
  readonly harnessId = "opencode" as const;
  readonly displayName = "OpenCode";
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
    const models = modelsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("Error") && !l.startsWith("Usage"))
      .map((id) => ({ id, label: id }));
    const authRes = await runCommand("opencode", ["--standalone", "auth", "list", "--format", "json"], { env, timeoutMs: 30_000 });
    let authenticated = false; let accountLabel: string | undefined;
    try {
      const parsed = JSON.parse(authRes.stdout);
      if (Array.isArray(parsed)) {
        const withConnections = parsed.filter((e: any) => Array.isArray(e.connections) && e.connections.length > 0);
        authenticated = withConnections.length > 0;
        if (withConnections[0]?.name) accountLabel = String(withConnections[0].name);
      }
    } catch { /* fall through */ }
    if (Object.values(resolvedSecrets).some((v) => v.length > 0)) authenticated = true;
    return { authenticated, ...(accountLabel ? { accountLabel } : {}), models, quota: null };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    await ensureOpencodeDirs(opts.profile);
    // NOTE: `opencode acp` (v2.6.4) rejects `--standalone` in any position
    // ("Unrecognized flag"), unlike models/auth where it is accepted. XDG
    // isolation still gives each profile its own opencode.db/auth state.
    // Permission auto-approval is handled by ACP auto-selection in AcpSession.
    const args = ["acp"];
    const client = AcpClient.spawn("opencode", args, { env: opencodeEnv(opts.profile, opts.resolvedSecrets), cwd: opts.cwd });
    return openAcpSession(client, opts);
  }
}
