import { spawn } from "node:child_process";
import type {
  TailscalePeer,
  TailscaleSelf,
  TailscaleStatus,
} from "@noodlecup/domain";

export interface TailscaleServeResult {
  ok: boolean;
  serveUrl: string | null;
  output: string;
  error: string | null;
}

export interface TailscaleOptions {
  timeoutMs?: number;
  /** Injectable environment (tests / controlled PATH). */
  env?: NodeJS.ProcessEnv;
}

/** Options for serve on/off; `httpsPort` selects a non-default HTTPS listener. */
export interface TailscaleServeOptions extends TailscaleOptions {
  /**
   * HTTPS listener port passed as `--https=<port>`. Omitted → tailscale's
   * default 443. On disable, a set `httpsPort` removes ONLY that port's
   * mapping so unrelated routes (e.g. `/pvvault` on :443) survive.
   */
  httpsPort?: number;
}

/** Options for status reads; `serveTargetPort` target-matches the serve URL. */
export interface TailscaleStatusOptions extends TailscaleOptions {
  /**
   * When set, `serveUrl` is reported only if a serve handler proxies to this
   * loopback port — never an unrelated route like `/pvvault → :8787`.
   */
  serveTargetPort?: number;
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
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv },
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

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function parseSelf(raw: unknown): TailscaleSelf | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const name = asString(obj.HostName) ?? asString(obj.DNSName);
  if (!name) return null;
  return {
    name,
    dnsName: asString(obj.DNSName),
    ips: asStringArray(obj.TailscaleIPs),
  };
}

function parsePeers(raw: unknown): TailscalePeer[] {
  if (typeof raw !== "object" || raw === null) return [];
  const out: TailscalePeer[] = [];
  for (const value of Object.values(raw as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const obj = value as Record<string, unknown>;
    const name = asString(obj.HostName) ?? asString(obj.DNSName);
    if (!name) continue;
    out.push({
      name,
      dnsName: asString(obj.DNSName),
      ips: asStringArray(obj.TailscaleIPs),
      online: obj.Online === true,
      os: asString(obj.OS),
    });
  }
  return out;
}

/**
 * True when a serve handler `Proxy` target points at `http://<loopback>:<port>`.
 * Shared by `parseTailscaleServeUrl` and network-info serve discovery.
 */
export function isLoopbackProxyTargetForPort(proxyUrl: string, port: number): boolean {
  try {
    const parsed = new URL(proxyUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (!isLoopback) return false;
    const effectivePort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return Number(effectivePort) === port;
  } catch {
    return false;
  }
}

function serveUrlForHostKey(hostKey: string): string {
  const clean = hostKey.replace(/:443$/, "");
  return `https://${clean}${hostKey.endsWith(":443") || !hostKey.includes(":") ? "/" : ""}`;
}

/**
 * Extract an https URL from `tailscale serve` output or `serve status` JSON.
 *
 * With `targetPort`, a JSON `Web` map is only reflected when one of its
 * handlers proxies to `http://<loopback>:<targetPort>` — so the returned URL
 * is always THIS server's serve route, never an unrelated one (e.g.
 * `/pvvault → :8787`); no match → `null`. Without `targetPort`, the legacy
 * first-Web-key behavior is preserved for plain discovery/fallback callers.
 */
export function parseTailscaleServeUrl(text: string, targetPort?: number): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "object" && parsed !== null) {
      const web = (parsed as Record<string, unknown>).Web;
      if (typeof web === "object" && web !== null) {
        const entries = Object.entries(web as Record<string, unknown>);
        if (targetPort !== undefined) {
          for (const [hostKey, cfg] of entries) {
            const handlers =
              typeof cfg === "object" && cfg !== null
                ? (cfg as Record<string, unknown>).Handlers
                : undefined;
            if (typeof handlers !== "object" || handlers === null) continue;
            for (const handler of Object.values(handlers as Record<string, unknown>)) {
              const proxy =
                typeof handler === "object" && handler !== null
                  ? (handler as Record<string, unknown>).Proxy
                  : undefined;
              if (typeof proxy === "string" && isLoopbackProxyTargetForPort(proxy, targetPort)) {
                return serveUrlForHostKey(hostKey);
              }
            }
          }
          return null; // serve active, but not for this server — stay honest
        }
        const host = entries[0]?.[0];
        if (host) return serveUrlForHostKey(host);
      }
    }
  } catch {
    /* not JSON; parse plain output below */
  }
  const m = /https:\/\/[^\s"'<>]+/.exec(trimmed);
  if (!m) return null;
  return m[0].replace(/:443(?=\/|$)/, "") || null;
}

function parseTailscaleStatusJson(text: string): Omit<TailscaleStatus, "installed" | "serveUrl"> {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const backendState = asString(parsed.BackendState);
  const self = parseSelf(parsed.Self);
  const peers = parsePeers(parsed.Peer);
  const loggedIn = backendState === "Running" || (self !== null && backendState !== "NeedsLogin" && backendState !== "Stopped");
  return {
    loggedIn,
    self,
    peers,
    error: null,
  };
}

/** Reads `tailscale status --json`; missing CLI returns an honest `installed: false`. */
export async function getTailscaleStatus(opts: TailscaleStatusOptions = {}): Promise<TailscaleStatus> {
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const res = await spawnCapture("tailscale", ["status", "--json"], {
    timeoutMs,
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (res.spawnError) {
    const notInstalled = /ENOENT/.test(res.spawnError);
    return {
      installed: false,
      loggedIn: false,
      self: null,
      peers: [],
      serveUrl: null,
      error: notInstalled ? "tailscale CLI not installed" : res.spawnError,
    };
  }
  if (res.timedOut) {
    return {
      installed: true,
      loggedIn: false,
      self: null,
      peers: [],
      serveUrl: null,
      error: `tailscale status timed out after ${timeoutMs}ms`,
    };
  }
  if (res.code !== 0) {
    return {
      installed: true,
      loggedIn: false,
      self: null,
      peers: [],
      serveUrl: null,
      error: res.stderr.trim().slice(0, 500) || `tailscale status exited with code ${res.code ?? -1}`,
    };
  }
  let parsed: Omit<TailscaleStatus, "installed" | "serveUrl">;
  try {
    parsed = parseTailscaleStatusJson(res.stdout);
  } catch {
    return {
      installed: true,
      loggedIn: false,
      self: null,
      peers: [],
      serveUrl: null,
      error: "Invalid JSON from tailscale status",
    };
  }
  // Best-effort serve detection; failure simply leaves serveUrl null.
  let serveUrl: string | null = null;
  const serve = await spawnCapture("tailscale", ["serve", "status", "--json"], {
    timeoutMs: Math.min(timeoutMs, 3_000),
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (!serve.spawnError && !serve.timedOut && serve.code === 0) {
    serveUrl = parseTailscaleServeUrl(serve.stdout, opts.serveTargetPort);
  }
  return { installed: true, serveUrl, ...parsed };
}

/**
 * Opt-in `tailscale serve --bg [--https=<httpsPort>] <port>` HTTPS MagicDNS
 * proxy. Requires an explicit `confirm: true`; refuses otherwise without
 * spawning anything. `httpsPort` omitted → tailscale default 443.
 */
export async function enableTailscaleServe(
  port: number,
  confirm: boolean,
  opts: TailscaleServeOptions = {},
): Promise<TailscaleServeResult> {
  if (confirm !== true) {
    return {
      ok: false,
      serveUrl: null,
      output: "",
      error: "Explicit confirmation required (confirm: true) before enabling tailscale serve",
    };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, serveUrl: null, output: "", error: "Invalid port" };
  }
  if (opts.httpsPort !== undefined && (!Number.isInteger(opts.httpsPort) || opts.httpsPort < 1 || opts.httpsPort > 65535)) {
    return { ok: false, serveUrl: null, output: "", error: "Invalid https port" };
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const res = await spawnCapture(
    "tailscale",
    [
      "serve",
      "--bg",
      ...(opts.httpsPort !== undefined ? [`--https=${opts.httpsPort}`] : []),
      String(port),
    ],
    {
    timeoutMs,
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (res.spawnError) {
    const error = /ENOENT/.test(res.spawnError) ? "tailscale CLI not installed" : res.spawnError;
    return { ok: false, serveUrl: null, output: res.stdout.trim(), error };
  }
  if (res.timedOut) {
    return { ok: false, serveUrl: null, output: res.stdout.trim(), error: `tailscale serve timed out after ${timeoutMs}ms` };
  }
  const output = res.stdout.trim();
  if (res.code === 0) {
    return { ok: true, serveUrl: parseTailscaleServeUrl(output), output, error: null };
  }
  return {
    ok: false,
    serveUrl: null,
    output,
    error: res.stderr.trim().slice(0, 500) || `tailscale serve exited with code ${res.code ?? -1}`,
  };
}

/**
 * Disables the HTTPS MagicDNS proxy. With `httpsPort`, runs
 * `tailscale serve --https=<port> off` so ONLY that port's mapping is removed
 * (unrelated routes like `/pvvault` on :443 survive); otherwise full `serve off`.
 */
export async function disableTailscaleServe(opts: TailscaleServeOptions = {}): Promise<TailscaleServeResult> {
  if (opts.httpsPort !== undefined && (!Number.isInteger(opts.httpsPort) || opts.httpsPort < 1 || opts.httpsPort > 65535)) {
    return { ok: false, serveUrl: null, output: "", error: "Invalid https port" };
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const res = await spawnCapture(
    "tailscale",
    opts.httpsPort !== undefined ? ["serve", `--https=${opts.httpsPort}`, "off"] : ["serve", "off"],
    {
    timeoutMs,
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (res.spawnError) {
    const error = /ENOENT/.test(res.spawnError) ? "tailscale CLI not installed" : res.spawnError;
    return { ok: false, serveUrl: null, output: res.stdout.trim(), error };
  }
  if (res.timedOut) {
    return { ok: false, serveUrl: null, output: res.stdout.trim(), error: `tailscale serve off timed out after ${timeoutMs}ms` };
  }
  const output = res.stdout.trim();
  if (res.code === 0) return { ok: true, serveUrl: null, output, error: null };
  return {
    ok: false,
    serveUrl: null,
    output,
    error: res.stderr.trim().slice(0, 500) || `tailscale serve off exited with code ${res.code ?? -1}`,
  };
}
