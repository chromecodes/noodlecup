import type { WebSearchErrorCode, WebSearchResponse, WebSearchResult } from "../types.js";
import { collapseWhitespace, decodeHtmlEntities, stripTags } from "../html.js";

export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 20;
export const SEARCH_TIMEOUT_MS = 8000;

export interface WebSearchOptions {
  limit?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Force a specific provider id (primarily for diagnostics/tests). */
  provider?: string;
}

interface ProviderContext {
  query: string;
  limit: number;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  isTimedOut: () => boolean;
}

interface ProviderOutcome {
  provider: string;
  results: WebSearchResult[];
  error?: WebSearchErrorCode;
  retryable?: boolean;
  status?: number;
  message?: string;
}

export interface SearchProviderSpec {
  id: string;
  kind: "api-key" | "keyless";
  envVar?: string;
  run(ctx: ProviderContext): Promise<ProviderOutcome>;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(limit)));
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function cleanText(value: unknown): string {
  return collapseWhitespace(decodeHtmlEntities(str(value)));
}

function normalizeResult(raw: {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
  published?: unknown;
}): WebSearchResult | null {
  const title = cleanText(raw.title);
  let url = str(raw.url).trim();
  if (!url) return null;
  // Protocol-relative and redirect-wrapped URLs are resolved by callers.
  if (url.startsWith("//")) url = `https:${url}`;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  } catch {
    return null;
  }
  const snippet = stripTags(str(raw.snippet));
  const published = cleanText(raw.published);
  return {
    title: title || url,
    url,
    snippet,
    ...(published ? { published } : {}),
  };
}

function finalize(provider: string, rawResults: WebSearchResult[], limit: number): ProviderOutcome {
  const results = rawResults.slice(0, limit);
  if (results.length === 0) {
    return { provider, results: [], error: "no_results", retryable: false };
  }
  return { provider, results };
}

function failed(
  provider: string,
  error: WebSearchErrorCode,
  retryable: boolean,
  status?: number,
  message?: string,
): ProviderOutcome {
  return {
    provider,
    results: [],
    error,
    retryable,
    ...(status !== undefined ? { status } : {}),
    ...(message ? { message } : {}),
  };
}

function outcomeForStatus(provider: string, status: number): ProviderOutcome {
  if (status === 401 || status === 403) {
    return failed(provider, "auth_error", false, status, `Provider authentication failed (HTTP ${status})`);
  }
  if (status === 429) {
    return failed(provider, "rate_limited", true, status, "Provider rate limited the request (HTTP 429)");
  }
  return failed(provider, "http_error", status >= 500, status, `Provider returned HTTP ${status}`);
}

interface FetchTextResult {
  ok: boolean;
  status?: number;
  text?: string;
  outcome?: ProviderOutcome;
}

async function fetchText(
  ctx: ProviderContext,
  provider: string,
  url: string,
  init: RequestInit = {},
): Promise<FetchTextResult> {
  try {
    const res = await ctx.fetchImpl(url, { ...init, signal: ctx.signal });
    const text = await res.text();
    return { ok: true, status: res.status, text };
  } catch {
    if (ctx.isTimedOut()) {
      return { ok: false, outcome: failed(provider, "timeout", true, undefined, "Web search timed out") };
    }
    return { ok: false, outcome: failed(provider, "network_error", true, undefined, "Web search network error") };
  }
}

function parseJson(text: string | undefined): any {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Explicit bot/captcha challenge detection for keyless HTML search. */
export function detectSearchBotChallenge(html: string, status?: number): boolean {
  if (status === 202 || status === 403) return true;
  const lower = html.toLowerCase();
  return (
    /(?:captcha|are you a robot|verify you are human|unusual traffic|anomaly-modal|challenge-form|bot detection|access denied|ddos-guard|cloudflare challenge)/i.test(
      lower,
    ) && !/result__a|result__snippet/.test(lower)
  );
}

function attrFromTag(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function resolveDuckDuckGoUrl(href: string): string {
  let url = decodeHtmlEntities(href.trim());
  if (url.startsWith("//")) url = `https:${url}`;
  try {
    const parsed = new URL(url, "https://duckduckgo.com");
    const redirect = parsed.searchParams.get("uddg");
    if (redirect) return decodeURIComponent(redirect);
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Pure parser for DuckDuckGo's lightweight HTML results page. */
export function parseDuckDuckGoHtml(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html))) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    if (!/\bclass\s*=\s*["'][^"']*result__a[^"']*["']/i.test(attrs)) continue;
    const href = attrFromTag(attrs, "href");
    if (!href) continue;
    const url = resolveDuckDuckGoUrl(href);
    const normalized = normalizeResult({ title: stripTags(inner), url, snippet: "" });
    if (normalized) results.push(normalized);
  }
  if (results.length === 0) return results;

  const snippetRe = /<[^>]*\bclass\s*=\s*["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;
  let snippetMatch: RegExpExecArray | null;
  let index = 0;
  while ((snippetMatch = snippetRe.exec(html)) && index < results.length) {
    const result = results[index]!;
    result.snippet = stripTags(snippetMatch[1] ?? "");
    index += 1;
  }
  return results;
}

/** Pure parser for Wikipedia's action=query&list=search JSON response. */
export function parseWikipediaJson(json: unknown): WebSearchResult[] {
  const search = (json as any)?.query?.search;
  if (!Array.isArray(search)) return [];
  const out: WebSearchResult[] = [];
  for (const item of search) {
    const title = str(item?.title);
    if (!title) continue;
    const result = normalizeResult({
      title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      snippet: item?.snippet,
      published: item?.timestamp,
    });
    if (result) out.push(result);
  }
  return out;
}

/** Pure parser for GitHub repository search JSON. */
export function parseGithubJson(json: unknown): WebSearchResult[] {
  const items = (json as any)?.items;
  if (!Array.isArray(items)) return [];
  const out: WebSearchResult[] = [];
  for (const item of items) {
    const result = normalizeResult({
      title: item?.full_name ?? item?.name,
      url: item?.html_url,
      snippet: item?.description ?? item?.body,
      published: item?.pushed_at ?? item?.updated_at,
    });
    if (result) out.push(result);
  }
  return out;
}

export function parseBraveJson(json: unknown): WebSearchResult[] {
  const items = (json as any)?.web?.results;
  if (!Array.isArray(items)) return [];
  return items
    .map((item: any) =>
      normalizeResult({
        title: item?.title,
        url: item?.url,
        snippet: item?.description,
        published: item?.page_age ?? item?.age,
      }),
    )
    .filter((r: WebSearchResult | null): r is WebSearchResult => r !== null);
}

export function parseExaJson(json: unknown): WebSearchResult[] {
  const items = (json as any)?.results;
  if (!Array.isArray(items)) return [];
  return items
    .map((item: any) =>
      normalizeResult({
        title: item?.title,
        url: item?.url,
        snippet: item?.text ?? item?.summary ?? item?.highlights?.[0],
        published: item?.publishedDate ?? item?.published_date,
      }),
    )
    .filter((r: WebSearchResult | null): r is WebSearchResult => r !== null);
}

export function parseTavilyJson(json: unknown): WebSearchResult[] {
  const items = (json as any)?.results;
  if (!Array.isArray(items)) return [];
  return items
    .map((item: any) =>
      normalizeResult({
        title: item?.title,
        url: item?.url,
        snippet: item?.content,
        published: item?.published_date,
      }),
    )
    .filter((r: WebSearchResult | null): r is WebSearchResult => r !== null);
}

export function parseSerperJson(json: unknown): WebSearchResult[] {
  const items = (json as any)?.organic;
  if (!Array.isArray(items)) return [];
  return items
    .map((item: any) =>
      normalizeResult({
        title: item?.title,
        url: item?.link,
        snippet: item?.snippet,
        published: item?.date,
      }),
    )
    .filter((r: WebSearchResult | null): r is WebSearchResult => r !== null);
}

async function runBrave(ctx: ProviderContext): Promise<ProviderOutcome> {
  const apiKey = ctx.env.BRAVE_API_KEY ?? "";
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(ctx.query)}&count=${ctx.limit}`;
  const res = await fetchText(ctx, "brave", url, {
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
  });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("brave", res.status!);
  return finalize("brave", parseBraveJson(parseJson(res.text)), ctx.limit);
}

async function runExa(ctx: ProviderContext): Promise<ProviderOutcome> {
  const apiKey = ctx.env.EXA_API_KEY ?? "";
  const res = await fetchText(ctx, "exa", "https://api.exa.ai/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      query: ctx.query,
      numResults: ctx.limit,
      contents: { text: { maxCharacters: 400 } },
    }),
  });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("exa", res.status!);
  return finalize("exa", parseExaJson(parseJson(res.text)), ctx.limit);
}

async function runTavily(ctx: ProviderContext): Promise<ProviderOutcome> {
  const apiKey = ctx.env.TAVILY_API_KEY ?? "";
  const res = await fetchText(ctx, "tavily", "https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey, query: ctx.query, max_results: ctx.limit, search_depth: "basic" }),
  });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("tavily", res.status!);
  return finalize("tavily", parseTavilyJson(parseJson(res.text)), ctx.limit);
}

async function runSerper(ctx: ProviderContext): Promise<ProviderOutcome> {
  const apiKey = ctx.env.SERPER_API_KEY ?? "";
  const res = await fetchText(ctx, "serper", "https://google.serper.dev/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ q: ctx.query, num: ctx.limit }),
  });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("serper", res.status!);
  return finalize("serper", parseSerperJson(parseJson(res.text)), ctx.limit);
}

async function runDuckDuckGo(ctx: ProviderContext): Promise<ProviderOutcome> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(ctx.query)}`;
  const res = await fetchText(ctx, "duckduckgo", url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent": "Mozilla/5.0 (compatible; NoodlecupBrowser/0.1)",
    },
  });
  if (!res.ok) return res.outcome!;
  const status = res.status!;
  const html = res.text ?? "";
  if (detectSearchBotChallenge(html, status)) {
    return failed("duckduckgo", "bot_challenge", false, status, "DuckDuckGo presented a bot challenge");
  }
  if (status === 429) return outcomeForStatus("duckduckgo", status);
  if (status < 200 || status >= 300) return outcomeForStatus("duckduckgo", status);
  return finalize("duckduckgo", parseDuckDuckGoHtml(html), ctx.limit);
}

async function runWikipedia(ctx: ProviderContext): Promise<ProviderOutcome> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=${ctx.limit}&srsearch=${encodeURIComponent(ctx.query)}`;
  const res = await fetchText(ctx, "wikipedia", url, { headers: { Accept: "application/json" } });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("wikipedia", res.status!);
  return finalize("wikipedia", parseWikipediaJson(parseJson(res.text)), ctx.limit);
}

async function runGithub(ctx: ProviderContext): Promise<ProviderOutcome> {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(ctx.query)}&per_page=${ctx.limit}`;
  const res = await fetchText(ctx, "github", url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "NoodlecupBrowser/0.1" },
  });
  if (!res.ok) return res.outcome!;
  if (res.status! < 200 || res.status! >= 300) return outcomeForStatus("github", res.status!);
  return finalize("github", parseGithubJson(parseJson(res.text)), ctx.limit);
}

/** Ordered provider table: key-backed providers first, then keyless fallbacks. */
export const SEARCH_PROVIDERS: readonly SearchProviderSpec[] = Object.freeze([
  { id: "brave", kind: "api-key", envVar: "BRAVE_API_KEY", run: runBrave },
  { id: "exa", kind: "api-key", envVar: "EXA_API_KEY", run: runExa },
  { id: "tavily", kind: "api-key", envVar: "TAVILY_API_KEY", run: runTavily },
  { id: "serper", kind: "api-key", envVar: "SERPER_API_KEY", run: runSerper },
  { id: "duckduckgo", kind: "keyless", run: runDuckDuckGo },
  { id: "wikipedia", kind: "keyless", run: runWikipedia },
  { id: "github", kind: "keyless", run: runGithub },
]);

function createDeadline(timeoutMs: number, external?: AbortSignal): {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  dispose: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("web search timeout"));
  }, timeoutMs);
  timer.unref?.();
  const onExternalAbort = () => {
    controller.abort(external?.reason ?? new Error("aborted"));
  };
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    },
  };
}

const ERROR_PRIORITY: Record<WebSearchErrorCode, number> = {
  empty_query: 0,
  no_results: 1,
  auth_error: 2,
  http_error: 2,
  rate_limited: 3,
  network_error: 3,
  timeout: 4,
  bot_challenge: 5,
};

/**
 * Provider-agnostic web search. Uses key-backed providers when their env vars
 * are present and falls back to keyless search engines. Honest error codes
 * (bot_challenge, rate_limited, timeout, ...) are returned instead of scraping
 * garbage HTML.
 */
export async function webSearch(query: string, opts: WebSearchOptions = {}): Promise<WebSearchResponse> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { query, provider: "none", results: [], error: "empty_query", retryable: false };
  }
  const limit = clampLimit(opts.limit);
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs !== undefined && opts.timeoutMs > 0 ? opts.timeoutMs : SEARCH_TIMEOUT_MS;
  const deadline = createDeadline(timeoutMs, opts.signal);
  const ctx: ProviderContext = {
    query: trimmed,
    limit,
    env,
    fetchImpl,
    signal: deadline.signal,
    isTimedOut: deadline.isTimedOut,
  };

  let providers = SEARCH_PROVIDERS.filter(
    (p) => p.kind === "keyless" || Boolean(p.envVar && (env[p.envVar] ?? "").trim()),
  );
  if (opts.provider) providers = providers.filter((p) => p.id === opts.provider);

  let bestFailure: ProviderOutcome | null = null;
  let lastProvider = "none";
  try {
    for (const provider of providers) {
      lastProvider = provider.id;
      let outcome: ProviderOutcome;
      try {
        outcome = await provider.run(ctx);
      } catch {
        if (deadline.isTimedOut()) {
          outcome = failed(provider.id, "timeout", true, undefined, "Web search timed out");
        } else {
          outcome = failed(provider.id, "network_error", true, undefined, "Web search network error");
        }
      }
      if (outcome.results.length > 0) {
        return { query: trimmed, provider: provider.id, results: outcome.results.slice(0, limit) };
      }
      if (!bestFailure || ERROR_PRIORITY[outcome.error ?? "no_results"] > ERROR_PRIORITY[bestFailure.error ?? "no_results"]) {
        bestFailure = outcome;
      }
      if (deadline.isTimedOut()) break;
    }
  } finally {
    deadline.dispose();
  }

  const failure = bestFailure;
  if (!failure) {
    return {
      query: trimmed,
      provider: lastProvider,
      results: [],
      error: opts.provider ? "http_error" : "no_results",
      retryable: false,
      message: opts.provider ? `Unknown or unconfigured provider: ${opts.provider}` : "No search providers were available",
    };
  }
  return {
    query: trimmed,
    provider: failure.provider,
    results: [],
    error: failure.error ?? "no_results",
    retryable: failure.retryable ?? false,
    ...(failure.status !== undefined ? { status: failure.status } : {}),
    ...(failure.message ? { message: failure.message } : {}),
  };
}
