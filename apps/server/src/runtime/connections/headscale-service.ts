import { spawn, type ChildProcess } from "node:child_process";
import type { Repositories } from "@noodlecup/db";
import type {
  HeadscalePreauthKeyInput,
  HeadscaleSubmode,
  MeshNodeRecord,
  MeshSettingsRecord,
} from "@noodlecup/domain";
import type { MeshNodeSyncInput } from "@noodlecup/db";
import type { SecretStore } from "../../secrets/store.js";
import { getTailscaleStatus } from "./tailscale-service.js";

export const HEADSCALE_API_KEY_SECRET_REF = "mesh:headscale:api_key";

export interface HeadscaleServiceOptions {
  repos: Repositories;
  secretStore: SecretStore;
  home?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

interface SpawnCaptureResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: string | null;
}

function spawnCapture(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv; cwd?: string },
): Promise<SpawnCaptureResult> {
  return new Promise((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: string | null = null;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const child = spawn(cmd, args, {
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolveDone({ code, stdout, stderr, timedOut, spawnError });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }, 1000);
      killTimer.unref?.();
    }, opts.timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 200_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 200_000) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      spawnError = err.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

export interface HeadscaleInfo {
  installed: boolean;
  version: string | null;
  error: string | null;
}

/** Extract the first semver-ish token from `headscale version` output. */
export function parseHeadscaleVersion(text: string): string | null {
  const match = /v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)/.exec(text);
  return match ? match[0]!.replace(/^v/, "") : null;
}

export interface HeadscaleStatus {
  installed: boolean;
  version: string | null;
  managedRunning: boolean;
  submode: HeadscaleSubmode;
  loginServerUrl: string | null;
  error: string | null;
}

export interface HeadscalePreauthKeyResult {
  ok: boolean;
  installed?: boolean;
  key?: string;
  user?: string;
  reusable?: boolean;
  ephemeral?: boolean;
  expirationHours?: number;
  loginServerUrl?: string | null;
  tailscaleUpCommand?: string;
  qrPayload?: string;
  error?: string;
}

export interface HeadscaleNodeSyncResult {
  ok: boolean;
  installed: boolean;
  synced: boolean;
  nodes: MeshNodeRecord[];
  syncedAt?: number;
  error?: string;
}

/** Parse `headscale nodes list -o json` into repository sync inputs. */
export function parseHeadscaleNodes(
  text: string,
  baseDomain: string | null = null,
): MeshNodeSyncInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { nodes?: unknown }).nodes)
      ? ((parsed as { nodes: unknown[] }).nodes)
      : [];
  const out: MeshNodeSyncInput[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const node = item as Record<string, unknown>;
    const id = node.id ?? node.ID ?? null;
    const nodeKey =
      typeof node.node_key === "string"
        ? node.node_key
        : typeof node.NodeKey === "string"
          ? node.NodeKey
          : id !== null
            ? `node-${String(id)}`
            : null;
    if (!nodeKey) continue;
    const nameRaw =
      (typeof node.given_name === "string" && node.given_name) ||
      (typeof node.name === "string" && node.name) ||
      (typeof node.hostname === "string" && node.hostname) ||
      nodeKey;
    const dnsName =
      typeof node.dns_name === "string" && node.dns_name
        ? node.dns_name
        : baseDomain
          ? `${nameRaw}.${baseDomain}`
          : null;
    const ipsRaw = Array.isArray(node.ip_addresses)
      ? node.ip_addresses
      : Array.isArray(node.ips)
        ? node.ips
        : [];
    const ips = ipsRaw.filter((x): x is string => typeof x === "string");
    const userObj = node.user;
    const userLabel =
      typeof userObj === "object" && userObj !== null && typeof (userObj as { name?: unknown }).name === "string"
        ? (userObj as { name: string }).name
        : typeof node.user_name === "string"
          ? node.user_name
          : typeof node.user === "string"
            ? node.user
            : null;
    const lastSeenRaw = node.last_seen ?? node.lastSeen;
    let lastSeenAt: number | null = null;
    if (typeof lastSeenRaw === "number" && Number.isFinite(lastSeenRaw)) {
      lastSeenAt = lastSeenRaw < 100_000_000_000 ? Math.round(lastSeenRaw * 1000) : Math.round(lastSeenRaw);
    } else if (typeof lastSeenRaw === "string" && lastSeenRaw.trim()) {
      const ms = Date.parse(lastSeenRaw);
      if (Number.isFinite(ms)) lastSeenAt = ms;
    }
    const online = node.online === true || node.Online === true;
    out.push({
      nodeKey,
      name: nameRaw,
      dnsName,
      ips,
      userLabel,
      online,
      lastSeenAt,
    });
  }
  return out;
}

/** Parse a pre-auth key from JSON (`{key}`) or plain text output. */
export function parsePreauthKeyOutput(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "string" && parsed.trim()) return parsed.trim();
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0];
      if (typeof first === "object" && first !== null) {
        const key = (first as { key?: unknown }).key;
        if (typeof key === "string" && key.trim()) return key.trim();
      }
    }
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as { key?: unknown }).key === "string") {
      return (parsed as { key: string }).key.trim();
    }
  } catch {
    /* plain text output */
  }
  const match = /hskey-auth-[A-Za-z0-9_-]+/.exec(trimmed);
  return match ? match[0] : null;
}

/** Pure HuJSON/JSON ACL policy generator for Headscale. */
export function buildAclPolicy(
  settings: MeshSettingsRecord,
  nodes: readonly Pick<MeshNodeRecord, "name" | "dnsName" | "userLabel" | "ips">[] = [],
): Record<string, unknown> {
  const hosts: Record<string, string> = {};
  for (const node of nodes) {
    const target = node.dnsName ?? node.ips[0] ?? null;
    if (target) hosts[node.name] = target;
  }
  const users = [...new Set(nodes.map((n) => n.userLabel).filter((u): u is string => Boolean(u)))];
  const adminGroup = users.length > 0 ? users.map((u) => `${u}@`) : ["local-user@"];
  return {
    ...(settings.baseDomain ? { baseDomain: settings.baseDomain } : {}),
    groups: {
      "group:admin": adminGroup,
    },
    tagOwners: {
      "tag:noodlecup": ["group:admin"],
    },
    hosts,
    acls: [
      { action: "accept", src: ["group:admin"], dst: ["*:*"] },
      { action: "accept", src: ["tag:noodlecup"], dst: ["tag:noodlecup:*"] },
    ],
    ssh: [],
  };
}

/** Pure Docker Compose template for a self-hosted Headscale + optional embedded DERP. */
export function buildHeadscaleComposeTemplate(settings: Pick<MeshSettingsRecord, "embeddedDerpEnabled" | "derpPort" | "baseDomain" | "loginServerUrl">): string {
  const derpPort = settings.derpPort > 0 ? settings.derpPort : 3478;
  const ports = [
    "    - \"8080:8080\"",
    "    - \"50443:50443\"",
    ...(settings.embeddedDerpEnabled ? [`    - "${derpPort}:${derpPort}/udp"`] : []),
  ].join("\n");
  const serverUrl = settings.loginServerUrl ?? (settings.baseDomain ? `https://headscale.${settings.baseDomain}` : "https://headscale.example.com");
  const derpConfig = settings.embeddedDerpEnabled
    ? `# Embedded DERP (WireGuard data plane remains peer-to-peer E2EE)
# config.yaml:
#   derp:
#     server:
#       enabled: true
#       region_id: 999
#       stun_listen_addr: "0.0.0.0:${derpPort}"
#     urls:
#       - https://controlplane.tailscale.com/derpmap/default
`
    : "";
  return `# Headscale self-hosted coordination server (BSD-3-Clause).
# Server URL: ${serverUrl}
# Put config.yaml in ./config, data in ./data.
${derpConfig}services:
  headscale:
    image: docker.io/headscale/headscale:stable
    command: serve
    restart: unless-stopped
    ports:
${ports}
    volumes:
      - ./config:/etc/headscale
      - ./data:/var/lib/headscale
  headscale-admin:
    image: docker.io/goodieshq/headscale-admin:latest
    restart: unless-stopped
    ports:
      - "8081:80"
`;
}

/** Pure shell-free command preview for joining a node to a self-hosted mesh. */
export function buildTailscaleUpCommand(loginServerUrl: string | null, authKey?: string | null): string {
  const parts = ["tailscale", "up"];
  if (loginServerUrl) parts.push("--login-server", loginServerUrl);
  if (authKey) parts.push("--authkey", authKey);
  return parts.join(" ");
}

export function buildQrJoinPayload(
  loginServerUrl: string | null,
  authKey?: string | null,
  command?: string,
): string {
  return JSON.stringify({
    v: 1,
    kind: "noodlecup-mesh-join",
    loginServerUrl,
    ...(authKey ? { authKey } : {}),
    command: command ?? buildTailscaleUpCommand(loginServerUrl, authKey),
  });
}

/**
 * Headscale coordination-plane manager: managed `headscale serve` sidecar or
 * external URL, pre-auth key minting (returned once, never persisted/logged),
 * ACL + Compose template generation, and node inventory sync. Honest
 * `installed:false` when the `headscale` CLI is absent.
 */
export class HeadscaleService {
  private readonly repos: Repositories;
  private readonly secretStore: SecretStore;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly timeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private managedChild: ChildProcess | null = null;

  constructor(opts: HeadscaleServiceOptions) {
    this.repos = opts.repos;
    this.secretStore = opts.secretStore;
    this.env = opts.env;
    this.timeoutMs = opts.timeoutMs ?? 5_000;
    this.platform = opts.platform ?? process.platform;
  }

  private spawnOpts(timeoutMs = this.timeoutMs): { timeoutMs: number; env?: NodeJS.ProcessEnv } {
    return { timeoutMs, ...(this.env ? { env: this.env } : {}) };
  }

  async info(): Promise<HeadscaleInfo> {
    if (this.platform === "win32") {
      return { installed: false, version: null, error: "headscale is not supported on Windows" };
    }
    let res = await spawnCapture("headscale", ["version"], this.spawnOpts());
    if (!res.spawnError && res.code !== 0) {
      res = await spawnCapture("headscale", ["--version"], this.spawnOpts());
    }
    if (res.spawnError) {
      const absent = /ENOENT/i.test(res.spawnError);
      return {
        installed: false,
        version: null,
        error: absent ? null : res.spawnError,
      };
    }
    if (res.timedOut) {
      return { installed: true, version: null, error: `headscale version timed out after ${this.timeoutMs}ms` };
    }
    if (res.code !== 0) {
      return {
        installed: true,
        version: null,
        error: res.stderr.trim().slice(0, 500) || `headscale version exited with code ${res.code ?? -1}`,
      };
    }
    const version = parseHeadscaleVersion(`${res.stdout}\n${res.stderr}`);
    return { installed: true, version, error: null };
  }

  isManagedRunning(): boolean {
    return this.managedChild !== null && this.managedChild.exitCode === null && !this.managedChild.killed;
  }

  async status(): Promise<HeadscaleStatus> {
    const settings = this.repos.meshSettings.get();
    const info = await this.info();
    return {
      installed: info.installed,
      version: info.version,
      managedRunning: this.isManagedRunning(),
      submode: settings.headscaleSubmode,
      loginServerUrl: settings.loginServerUrl,
      error: info.error,
    };
  }

  async startManaged(): Promise<{
    ok: boolean;
    installed: boolean;
    running: boolean;
    pid: number | null;
    error: string | null;
  }> {
    if (this.isManagedRunning()) {
      return {
        ok: true,
        installed: true,
        running: true,
        pid: typeof this.managedChild?.pid === "number" ? this.managedChild.pid : null,
        error: null,
      };
    }
    const info = await this.info();
    if (!info.installed) {
      return {
        ok: false,
        installed: false,
        running: false,
        pid: null,
        error: "headscale CLI not installed",
      };
    }
    try {
      const child = spawn("headscale", ["serve"], {
        ...(this.env ? { env: this.env } : {}),
        stdio: "ignore",
        windowsHide: true,
      });
      this.managedChild = child;
      child.once("exit", () => {
        if (this.managedChild === child) this.managedChild = null;
      });
      child.once("error", () => {
        if (this.managedChild === child) this.managedChild = null;
      });
      await new Promise<void>((resolveReady) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolveReady();
        };
        child.once("spawn", done);
        child.once("error", done);
        setTimeout(done, 200).unref?.();
      });
      const running = this.isManagedRunning();
      return {
        ok: running,
        installed: true,
        running,
        pid: typeof child.pid === "number" ? child.pid : null,
        error: running ? null : "headscale serve failed to start",
      };
    } catch (e) {
      this.managedChild = null;
      return {
        ok: false,
        installed: true,
        running: false,
        pid: null,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async stopManaged(): Promise<{
    ok: boolean;
    installed: boolean;
    running: boolean;
    error: string | null;
  }> {
    const child = this.managedChild;
    if (!child || child.exitCode !== null) {
      this.managedChild = null;
      return { ok: true, installed: (await this.info()).installed, running: false, error: null };
    }
    await new Promise<void>((resolveStop) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolveStop();
      };
      const killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* gone */ }
        done();
      }, 2000);
      killTimer.unref?.();
      child.once("exit", done);
      try { child.kill("SIGTERM"); } catch { done(); }
    });
    if (this.managedChild === child) this.managedChild = null;
    return { ok: true, installed: true, running: false, error: null };
  }

  async apiKeyConfigured(): Promise<boolean> {
    const key = await this.secretStore.get(HEADSCALE_API_KEY_SECRET_REF);
    return key !== null && key.length > 0;
  }

  async mintPreauthKey(input: HeadscalePreauthKeyInput): Promise<HeadscalePreauthKeyResult> {
    const user = input.user?.trim() || "noodlecup";
    const reusable = input.reusable === true;
    const ephemeral = input.ephemeral === true;
    const expirationHours = input.expirationHours ?? 24;
    const info = await this.info();
    if (!info.installed) {
      return { ok: false, installed: false, error: "headscale CLI not installed" };
    }
    const args = ["preauthkeys", "create", "--user", user];
    if (reusable) args.push("--reusable");
    if (ephemeral) args.push("--ephemeral");
    args.push("--expiration", `${expirationHours}h`);
    const res = await spawnCapture("headscale", args, this.spawnOpts(15_000));
    if (res.spawnError) {
      return { ok: false, installed: false, error: /ENOENT/.test(res.spawnError) ? "headscale CLI not installed" : res.spawnError };
    }
    if (res.timedOut) {
      return { ok: false, installed: true, error: "headscale preauthkeys create timed out" };
    }
    if (res.code !== 0) {
      return {
        ok: false,
        installed: true,
        error: res.stderr.trim().slice(0, 500) || `headscale preauthkeys create exited with code ${res.code ?? -1}`,
      };
    }
    const key = parsePreauthKeyOutput(res.stdout);
    if (!key) {
      return { ok: false, installed: true, error: "headscale did not return a pre-auth key" };
    }
    const settings = this.repos.meshSettings.get();
    const loginServerUrl =
      settings.loginServerUrl ??
      (settings.baseDomain ? `https://headscale.${settings.baseDomain}` : null);
    const tailscaleUpCommand = buildTailscaleUpCommand(loginServerUrl, key);
    return {
      ok: true,
      installed: true,
      key,
      user,
      reusable,
      ephemeral,
      expirationHours,
      loginServerUrl,
      tailscaleUpCommand,
      qrPayload: buildQrJoinPayload(loginServerUrl, key, tailscaleUpCommand),
    };
  }

  async syncNodes(): Promise<HeadscaleNodeSyncResult> {
    const info = await this.info();
    if (!info.installed) {
      return {
        ok: false,
        installed: false,
        synced: false,
        nodes: this.repos.meshNodes.list(),
        error: "headscale CLI not installed",
      };
    }
    const res = await spawnCapture("headscale", ["nodes", "list", "-o", "json"], this.spawnOpts(15_000));
    if (res.spawnError) {
      return {
        ok: false,
        installed: false,
        synced: false,
        nodes: this.repos.meshNodes.list(),
        error: /ENOENT/.test(res.spawnError) ? "headscale CLI not installed" : res.spawnError,
      };
    }
    if (res.timedOut) {
      return {
        ok: false,
        installed: true,
        synced: false,
        nodes: this.repos.meshNodes.list(),
        error: "headscale nodes list timed out",
      };
    }
    if (res.code !== 0) {
      return {
        ok: false,
        installed: true,
        synced: false,
        nodes: this.repos.meshNodes.list(),
        error: res.stderr.trim().slice(0, 500) || `headscale nodes list exited with code ${res.code ?? -1}`,
      };
    }
    let parsed: MeshNodeSyncInput[];
    try {
      parsed = parseHeadscaleNodes(res.stdout, this.repos.meshSettings.get().baseDomain);
    } catch (e) {
      return {
        ok: false,
        installed: true,
        synced: false,
        nodes: this.repos.meshNodes.list(),
        error: `invalid headscale nodes JSON: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    const syncedAt = Date.now();
    const saved = this.repos.meshNodes.replaceAll(parsed, syncedAt);
    return { ok: true, installed: true, synced: true, nodes: saved, syncedAt };
  }

  /** Combined mesh status payload for `GET /api/mesh/status` + CLI. */
  async fullStatus(): Promise<Record<string, unknown>> {
    const settings = this.repos.meshSettings.get();
    const [headscale, tailscale] = await Promise.all([
      this.status(),
      getTailscaleStatus({ ...(this.env ? { env: this.env } : {}) }),
    ]);
    const nodes = this.repos.meshNodes.list();
    return {
      mode: settings.mode,
      settings,
      headscale,
      tailscale,
      nodes,
      aclPolicy: buildAclPolicy(settings, nodes),
      apiKeyConfigured: await this.apiKeyConfigured(),
    };
  }
}
