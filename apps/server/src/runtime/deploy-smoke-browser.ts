import { isAllowedHttpTarget } from "./http-request.js";
import type { FetchLike } from "./observability-tools.js";

/**
 * Browser-backed `deploy_smoke` (observability-and-deploy-tools-blueprint §3.3):
 * a real headless-browser verification pass against a target URL. The browser
 * is behind an injectable `DeploySmokeBrowserRunner` seam mirroring the
 * `BrowserService` capabilities (open / consoleLogs / networkErrors /
 * perfMetrics / closeTab), so tests never launch a browser and the runner tab
 * is always closed in `finally`. Vitals are never fabricated — unavailable
 * metrics stay `null`, and an unavailable browser never yields `ok: true`.
 */

export interface DeploySmokeOpenTab {
  tabId?: string;
  url?: string;
  /** Some runners expose the response status at open time; else fetched separately. */
  httpStatus?: number | null;
}

export interface DeploySmokeConsoleEntry {
  level?: string | null;
  text?: string | null;
  message?: string | null;
}

export interface DeploySmokeNetworkError {
  url?: string | null;
  method?: string | null;
  status?: number | null;
  error?: string | null;
  message?: string | null;
}

/** Matches the `BrowserPerfMetrics` honesty contract: null when not exposed. */
export interface DeploySmokePerfMetrics {
  supported?: boolean;
  ttfbMs?: number | null;
  domContentLoadedMs?: number | null;
  loadMs?: number | null;
  lcpMs?: number | null;
  cls?: number | null;
  error?: string;
}

export interface DeploySmokeBrowserRunner {
  open(url: string): Promise<DeploySmokeOpenTab>;
  consoleLogs(opts?: { limit?: number }): Promise<DeploySmokeConsoleEntry[]>;
  networkErrors(opts?: { limit?: number }): Promise<DeploySmokeNetworkError[]>;
  perfMetrics(opts?: { tabId?: string }): Promise<DeploySmokePerfMetrics>;
  closeTab(tabId?: string): Promise<void>;
}

export interface DeploySmokeVitals {
  ttfbMs: number | null;
  dclMs: number | null;
  loadMs: number | null;
  lcpMs: number | null;
  cls: number | null;
}

export interface DeploySmokeBrowserReport {
  ok: boolean;
  url: string;
  httpStatus: number | null;
  consoleErrorCount: number;
  consoleErrors: string[];
  networkErrorCount: number;
  networkErrors: string[];
  vitals: DeploySmokeVitals | null;
  browserAvailable: boolean;
  error: string | null;
}

export interface DeploySmokeBrowserOptions {
  runner?: DeploySmokeBrowserRunner | null;
  /** Explicitly allow non-loopback targets (loopback default, http(s) only). */
  allowRemote?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  consoleLimit?: number;
  networkLimit?: number;
}

const MAX_ENTRY_LIMIT = 50;
const DEFAULT_ENTRY_LIMIT = 20;
const MAX_ERROR_TEXT_CHARS = 300;

function clampLimit(value: unknown, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(MAX_ENTRY_LIMIT, Math.max(1, n));
}

function boundText(text: string): string {
  return text.length > MAX_ERROR_TEXT_CHARS ? `${text.slice(0, MAX_ERROR_TEXT_CHARS)}…` : text;
}

function consoleErrorText(entry: DeploySmokeConsoleEntry): string {
  const raw = entry.text ?? entry.message ?? "console error";
  const level = typeof entry.level === "string" && entry.level ? entry.level : "error";
  return boundText(`[${level}] ${raw}`);
}

function networkErrorText(entry: DeploySmokeNetworkError): string {
  const method = typeof entry.method === "string" && entry.method ? entry.method : "GET";
  const url = typeof entry.url === "string" && entry.url ? entry.url : "unknown-url";
  const status = typeof entry.status === "number" ? ` ${entry.status}` : "";
  const detail = entry.error ?? entry.message ?? "network error";
  return boundText(`${method} ${url}${status}: ${detail}`);
}

function mapVitals(metrics: DeploySmokePerfMetrics | undefined | null): DeploySmokeVitals | null {
  if (!metrics || metrics.supported === false) return null;
  const pick = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const vitals: DeploySmokeVitals = {
    ttfbMs: pick(metrics.ttfbMs),
    dclMs: pick(metrics.domContentLoadedMs),
    loadMs: pick(metrics.loadMs),
    lcpMs: pick(metrics.lcpMs),
    cls: pick(metrics.cls),
  };
  return vitals;
}

/**
 * Bounded status probe for the target URL (used when the runner does not
 * expose the HTTP status itself). Body is cancelled immediately; failures
 * yield `null` rather than blocking the browser report.
 */
async function probeHttpStatus(
  url: string,
  timeoutMs: number,
  fetchImpl: FetchLike,
): Promise<number | null> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status;
  } catch {
    return null;
  }
}

function rejectedReport(url: string, error: string): DeploySmokeBrowserReport {
  return {
    ok: false,
    url,
    httpStatus: null,
    consoleErrorCount: 0,
    consoleErrors: [],
    networkErrorCount: 0,
    networkErrors: [],
    vitals: null,
    browserAvailable: false,
    error,
  };
}

/**
 * Run one browser smoke pass. Always closes the opened tab in `finally`;
 * close errors never mask the report. `ok` is false whenever the browser is
 * unavailable, the page fails to open, or any console/network error appears.
 */
export async function runDeploySmokeBrowser(
  rawUrl: string,
  opts: DeploySmokeBrowserOptions = {},
): Promise<DeploySmokeBrowserReport> {
  const urlInput = String(rawUrl ?? "").trim();
  let target: URL;
  try {
    target = isAllowedHttpTarget(urlInput, opts.allowRemote === true);
  } catch (err) {
    return rejectedReport(urlInput, err instanceof Error ? err.message : String(err));
  }

  const runner = opts.runner;
  if (!runner) {
    return rejectedReport(target.toString(), "browser session not available");
  }

  const consoleLimit = clampLimit(opts.consoleLimit, DEFAULT_ENTRY_LIMIT);
  const networkLimit = clampLimit(opts.networkLimit, DEFAULT_ENTRY_LIMIT);
  const timeoutMs = Math.min(30_000, Math.max(500, Math.floor(opts.timeoutMs ?? 10_000)));

  let tab: DeploySmokeOpenTab | null = null;
  try {
    tab = await runner.open(target.toString());
  } catch (err) {
    const openError = err instanceof Error ? err.message : String(err);
    try {
      await runner.closeTab();
    } catch {
      /* close errors never mask the report */
    }
    return {
      ok: false,
      url: target.toString(),
      httpStatus: null,
      consoleErrorCount: 0,
      consoleErrors: [],
      networkErrorCount: 0,
      networkErrors: [],
      vitals: null,
      browserAvailable: true,
      error: `Failed to open the page in the browser: ${openError}`,
    };
  }

  try {
    const [logs, network, metrics] = await Promise.allSettled([
      runner.consoleLogs({ limit: consoleLimit }),
      runner.networkErrors({ limit: networkLimit }),
      runner.perfMetrics(tab.tabId !== undefined ? { tabId: tab.tabId } : {}),
    ]);

    const consoleErrors = (
      logs.status === "fulfilled" ? logs.value : []
    )
      .filter((entry) => typeof entry.level === "string" && entry.level.toLowerCase() === "error")
      .slice(0, consoleLimit)
      .map(consoleErrorText);
    const networkErrors = (
      network.status === "fulfilled" ? network.value : []
    )
      .slice(0, networkLimit)
      .map(networkErrorText);
    const vitals = mapVitals(metrics.status === "fulfilled" ? metrics.value : null);

    let httpStatus: number | null =
      typeof tab.httpStatus === "number" && Number.isFinite(tab.httpStatus) ? tab.httpStatus : null;
    if (httpStatus === null) {
      httpStatus = await probeHttpStatus(
        tab.url ?? target.toString(),
        timeoutMs,
        opts.fetchImpl ?? fetch,
      );
    }

    const opened = true;
    const ok = opened && consoleErrors.length === 0 && networkErrors.length === 0;
    return {
      ok,
      url: tab.url ?? target.toString(),
      httpStatus,
      consoleErrorCount: consoleErrors.length,
      consoleErrors,
      networkErrorCount: networkErrors.length,
      networkErrors,
      vitals,
      browserAvailable: true,
      error: null,
    };
  } finally {
    try {
      await runner.closeTab(tab.tabId);
    } catch {
      /* close errors never mask the report */
    }
  }
}
