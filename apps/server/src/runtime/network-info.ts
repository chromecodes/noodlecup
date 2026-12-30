/**
 * Local network, Tailscale Serve, and Headscale discovery for Mobile Connect v2.
 *
 * Reuses `runSpawnCapture` (explicit argv, zero shell interpolation) and
 * `parseTailscaleServeUrl` so CLI probing is safe and non-duplicative.
 */

import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { Repositories } from "@noodlecup/db";
import type {
  HeadscaleInfo,
  NetworkInfo,
  NetworkRecommendedUrl,
  TailscaleInfo,
} from "@noodlecup/domain";
import { parseTailscaleServeUrl } from "./connections/tailscale-service.js";
import { runSpawnCapture, spawnMissingCli } from "./spawn-capture.js";

const TAILSCALE_TIMEOUT_MS = 3_000;

export type NetworkExecResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
};

export type NetworkExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<NetworkExecResult>;

export interface DiscoverNetworkInfoOptions {
  port: number;
  repos: Repositories;
  exec?: NetworkExecFn;
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
}

const defaultExec: NetworkExecFn = (cmd, args, opts) =>
  runSpawnCapture(cmd, args, { timeoutMs: opts?.timeoutMs ?? TAILSCALE_TIMEOUT_MS });

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/** Collect deduplicated private non-internal IPv4 addresses sorted stably. */
export function extractLanIpv4s(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): string[] {
  const seen = new Set<string>();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      const family = String(entry.family);
      if (family !== "IPv4" && family !== "4") continue;
      if (!isPrivateIpv4(entry.address)) continue;
      seen.add(entry.address);
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function isLoopbackProxyTargetForPort(proxyUrl: string, port: number): boolean {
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

function inspectServeForPort(
  serveStdout: string,
  port: number,
): { serveConfigured: boolean; serveUrl: string | null } {
  const trimmed = serveStdout.trim();
  if (!trimmed) return { serveConfigured: false, serveUrl: null };
  try {
    const parsed = JSON.parse(trimmed) as {
      Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
    };
    const web = parsed?.Web;
    if (web && typeof web === "object") {
      for (const [hostKey, cfg] of Object.entries(web)) {
        const handlers = cfg?.Handlers;
        if (!handlers || typeof handlers !== "object") continue;
        for (const handler of Object.values(handlers)) {
          if (typeof handler?.Proxy === "string" && isLoopbackProxyTargetForPort(handler.Proxy, port)) {
            const cleanHost = hostKey.replace(/:443$/, "");
            return { serveConfigured: true, serveUrl: `https://${cleanHost}` };
          }
        }
      }
      const fallback = parseTailscaleServeUrl(trimmed);
      return { serveConfigured: false, serveUrl: fallback ? fallback.replace(/\/+$/, "") : null };
    }
  } catch {
    /* non-JSON serve output */
  }
  const fallback = parseTailscaleServeUrl(trimmed);
  return { serveConfigured: false, serveUrl: fallback ? fallback.replace(/\/+$/, "") : null };
}

function cleanDnsName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\.+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

async function probeTailscale(
  port: number,
  exec: NetworkExecFn,
): Promise<TailscaleInfo> {
  const statusRes = await exec("tailscale", ["status", "--json"], {
    timeoutMs: TAILSCALE_TIMEOUT_MS,
  });

  if (spawnMissingCli("tailscale", statusRes)) {
    return {
      installed: false,
      loggedIn: false,
      dnsName: null,
      httpsEnabled: false,
      serveConfigured: false,
      suggestedUrl: null,
      note: "Tailscale CLI not installed. Install Tailscale or use Headscale / LAN fallback.",
    };
  }
  if (statusRes.timedOut) {
    return {
      installed: true,
      loggedIn: false,
      dnsName: null,
      httpsEnabled: false,
      serveConfigured: false,
      suggestedUrl: null,
      note: "tailscale status timed out.",
    };
  }
  if (statusRes.code !== 0) {
    return {
      installed: true,
      loggedIn: false,
      dnsName: null,
      httpsEnabled: false,
      serveConfigured: false,
      suggestedUrl: null,
      note: statusRes.stderr.trim().slice(0, 300) || "Tailscale is not logged in or stopped.",
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(statusRes.stdout) as Record<string, unknown>;
  } catch {
    return {
      installed: true,
      loggedIn: false,
      dnsName: null,
      httpsEnabled: false,
      serveConfigured: false,
      suggestedUrl: null,
      note: "Invalid JSON returned by tailscale status --json.",
    };
  }

  const backendState = typeof parsed.BackendState === "string" ? parsed.BackendState : "";
  const self =
    typeof parsed.Self === "object" && parsed.Self !== null
      ? (parsed.Self as Record<string, unknown>)
      : null;
  const dnsName = cleanDnsName(self?.DNSName);
  const certDomains = Array.isArray(parsed.CertDomains) ? parsed.CertDomains : [];
  const loggedIn =
    backendState === "Running" ||
    (self !== null && backendState !== "NeedsLogin" && backendState !== "Stopped");

  if (!loggedIn) {
    return {
      installed: true,
      loggedIn: false,
      dnsName,
      httpsEnabled: false,
      serveConfigured: false,
      suggestedUrl: null,
      note: backendState ? `Tailscale state: ${backendState}. Log in to enable HTTPS.` : "Tailscale is not logged in.",
    };
  }

  let serveConfigured = false;
  let serveUrl: string | null = null;
  const serveRes = await exec("tailscale", ["serve", "status", "--json"], {
    timeoutMs: TAILSCALE_TIMEOUT_MS,
  });
  if (!serveRes.timedOut && serveRes.code === 0) {
    const inspected = inspectServeForPort(serveRes.stdout, port);
    serveConfigured = inspected.serveConfigured;
    serveUrl = inspected.serveUrl;
  }

  const httpsEnabled = serveConfigured || certDomains.length > 0;
  const suggestedUrl =
    serveConfigured && serveUrl
      ? serveUrl
      : dnsName
        ? `https://${dnsName}`
        : null;

  let note: string | null = null;
  if (serveConfigured && serveUrl) {
    note = `tailscale serve is forwarding ${serveUrl} to local port ${port}.`;
  } else if (serveUrl && !serveConfigured) {
    note = `tailscale serve is configured for another port. Run "tailscale serve --bg ${port}" to expose this console.`;
  } else if (dnsName) {
    note = `Run "tailscale serve --bg ${port}" to enable automatic HTTPS for Web Push.`;
  }

  return {
    installed: true,
    loggedIn: true,
    dnsName,
    httpsEnabled,
    serveConfigured,
    suggestedUrl,
    note,
  };
}

function buildHeadscaleInfo(repos: Repositories, port: number): HeadscaleInfo {
  const settings = repos.meshSettings.get();
  if (settings.mode !== "headscale_self_hosted") {
    return {
      configured: false,
      mode: settings.mode,
      loginServerUrl: settings.loginServerUrl,
      baseDomain: settings.baseDomain,
      note: null,
    };
  }
  return {
    configured: true,
    mode: settings.mode,
    loginServerUrl: settings.loginServerUrl,
    baseDomain: settings.baseDomain,
    note:
      `Self-hosted Headscale does not auto-provision tailscale serve node certificates. ` +
      `Configure a reverse proxy (e.g., Caddy with a DNS-01 wildcard cert) forwarding HTTPS to http://127.0.0.1:${port} for Web Push.`,
  };
}

function buildRecommendedUrls(
  port: number,
  lanIps: string[],
  tailscale: TailscaleInfo,
  headscale: HeadscaleInfo,
): NetworkRecommendedUrl[] {
  const urls: NetworkRecommendedUrl[] = [];
  const seen = new Set<string>();
  const push = (entry: NetworkRecommendedUrl) => {
    const normalized = entry.url.replace(/\/+$/, "");
    if (seen.has(normalized)) return;
    seen.add(normalized);
    urls.push({ ...entry, url: normalized });
  };

  if (tailscale.suggestedUrl) {
    push({
      label: tailscale.serveConfigured
        ? "Tailscale HTTPS (active)"
        : "Tailscale HTTPS (run tailscale serve)",
      url: tailscale.suggestedUrl,
      kind: "tailscale",
      https: tailscale.suggestedUrl.startsWith("https://"),
    });
  }

  if (headscale.configured && headscale.baseDomain) {
    const cleanDomain = headscale.baseDomain.trim().replace(/^\.+|\.+$/g, "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (cleanDomain) {
      const host =
        tailscale.dnsName && tailscale.dnsName.endsWith(`.${cleanDomain}`)
          ? tailscale.dnsName
          : cleanDomain;
      push({
        label: "Headscale HTTPS (via reverse proxy)",
        url: `https://${host}`,
        kind: "headscale",
        https: true,
      });
    }
  }

  for (const ip of lanIps) {
    push({
      label: `LAN HTTP (${ip}) — no Web Push`,
      url: `http://${ip}:${port}`,
      kind: "lan",
      https: false,
    });
  }

  push({
    label: "Loopback HTTP (this machine only)",
    url: `http://127.0.0.1:${port}`,
    kind: "loopback",
    https: false,
  });

  return urls;
}

/** Discover LAN IPs, Tailscale status/serve state, and Headscale guidance. */
export async function discoverNetworkInfo(
  opts: DiscoverNetworkInfoOptions,
): Promise<NetworkInfo> {
  const exec = opts.exec ?? defaultExec;
  const getIfaces = opts.interfaces ?? networkInterfaces;
  const lanIps = extractLanIpv4s(getIfaces());
  const tailscale = await probeTailscale(opts.port, exec);
  const headscale = buildHeadscaleInfo(opts.repos, opts.port);
  const recommendedUrls = buildRecommendedUrls(opts.port, lanIps, tailscale, headscale);

  return {
    lanIps,
    tailscale,
    headscale,
    recommendedUrls,
    port: opts.port,
  };
}
