import type { SecretStore } from "../secrets/store.js";
import {
  BENCHMARK_SOURCE_IDS,
  parseArtificialAnalysisModels,
  parseOpenRouterModels,
  type BenchmarkModelRecord,
  type BenchmarkResponse,
  type BenchmarkSourceId,
  type BenchmarkSourceStatus,
} from "@noodlecup/domain";

// ---- Benchmarks fetcher & cache (docs/benchmark-module-blueprint.md §3.2) ----
// Live public HTTP feeds only — official JSON APIs, strict HTTPS constants
// (zero user-supplied URLs → zero SSRF), 10s timeout, hard body cap, and
// redacted errors that never echo the Artificial Analysis API key.

/** SecretStore ref for the optional Artificial Analysis API key (never logged, never persisted elsewhere). */
export const BENCHMARK_AA_KEY_REF = "benchmark:artificial_analysis_api_key";

const ARTIFICIAL_ANALYSIS_MODELS_URL = "https://artificialanalysis.ai/api/v2/language/models";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const FETCH_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_CHARS = 200;

/** Minimal structural response so tests can inject plain fetch doubles. */
export interface BenchmarkFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body?: ReadableStream<Uint8Array> | null;
}

export type BenchmarkFetchImpl = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<BenchmarkFetchResponse>;

export interface BenchmarkServiceOptions {
  secretStore: SecretStore;
  fetchImpl?: BenchmarkFetchImpl;
  now?: () => number;
  ttlMs?: number;
}

interface CacheEntry {
  at: number;
  models: BenchmarkModelRecord[];
  status: BenchmarkSourceStatus;
}

function redact(message: string, secrets: readonly string[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out.length > MAX_ERROR_CHARS ? `${out.slice(0, MAX_ERROR_CHARS)}…` : out;
}

function describeError(e: unknown, secrets: readonly string[]): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (e instanceof Error && e.name === "TimeoutError") return redact(`request timed out after ${FETCH_TIMEOUT_MS}ms`, secrets);
  if (e instanceof Error && e.name === "AbortError") return redact(`request aborted after ${FETCH_TIMEOUT_MS}ms`, secrets);
  return redact(raw, secrets);
}

/** Read at most MAX_BODY_BYTES from a response, else throw (hard body cap). */
async function readBodyText(res: BenchmarkFetchResponse): Promise<string> {
  const declared = res.headers.get("content-length");
  if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > MAX_BODY_BYTES) {
    throw new Error(`response body exceeds ${MAX_BODY_BYTES} byte limit`);
  }
  const body = res.body;
  if (!body || typeof body.getReader !== "function") {
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new Error(`response body exceeds ${MAX_BODY_BYTES} byte limit`);
    return text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value?.byteLength ?? 0;
    if (received > MAX_BODY_BYTES) {
      try { void reader.cancel(); } catch { /* noop */ }
      throw new Error(`response body exceeds ${MAX_BODY_BYTES} byte limit`);
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

/**
 * Live benchmark feed service: per-source fetch with 15-min in-memory TTL,
 * honest per-source statuses, and the optional Artificial Analysis key kept
 * exclusively in the SecretStore. One failing source never fails the board.
 */
export class BenchmarkService {
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: BenchmarkFetchImpl;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly cache = new Map<BenchmarkSourceId, CacheEntry>();

  constructor(opts: BenchmarkServiceOptions) {
    this.secretStore = opts.secretStore;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init) as unknown as Promise<BenchmarkFetchResponse>);
    this.now = opts.now ?? Date.now;
    this.ttlMs = opts.ttlMs ?? 15 * 60_000;
  }

  /** Whether an Artificial Analysis key is configured (existence only — value never leaves the SecretStore). */
  async hasArtificialAnalysisKey(): Promise<boolean> {
    const value = await this.secretStore.get(BENCHMARK_AA_KEY_REF);
    return value !== null && value.trim() !== "";
  }

  async setArtificialAnalysisKey(apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (trimmed === "") throw new Error("API key must not be empty");
    await this.secretStore.set(BENCHMARK_AA_KEY_REF, trimmed);
    this.invalidateCache("artificial_analysis");
  }

  async clearArtificialAnalysisKey(): Promise<void> {
    await this.secretStore.delete(BENCHMARK_AA_KEY_REF);
    this.invalidateCache("artificial_analysis");
  }

  invalidateCache(source?: BenchmarkSourceId): void {
    if (source) this.cache.delete(source);
    else this.cache.clear();
  }

  /**
   * Status-only snapshot: serves from cache when fresh, else fetches both
   * sources in parallel and stores the result.
   */
  async getStatus(): Promise<BenchmarkSourceStatus[]> {
    const { sources } = await this.getBenchmarks();
    return sources;
  }

  async getBenchmarks(opts: { refresh?: boolean; source?: BenchmarkSourceId | "all" } = {}): Promise<BenchmarkResponse> {
    const wanted: readonly BenchmarkSourceId[] = opts.source && opts.source !== "all" ? [opts.source] : BENCHMARK_SOURCE_IDS;
    const nowMs = this.now();
    const fetchedAtCandidates: number[] = [nowMs];
    for (const source of wanted) {
      await this.ensureSource(source, opts.refresh === true, nowMs, fetchedAtCandidates);
    }
    const sources: BenchmarkSourceStatus[] = BENCHMARK_SOURCE_IDS.map((s) => this.cache.get(s)?.status ?? {
      source: s,
      ok: false,
      requiresKey: s === "artificial_analysis",
      keyConfigured: false,
      fetchedAt: null,
      modelCount: 0,
      error: "not fetched yet",
    });
    const models = BENCHMARK_SOURCE_IDS.flatMap((s) => this.cache.get(s)?.models ?? []);
    return {
      models,
      sources,
      fetchedAt: fetchedAtCandidates.length > 0 ? Math.max(...fetchedAtCandidates) : nowMs,
    };
  }

  /** Fetch one source unless a fresh cached copy exists (or force refresh). */
  private async ensureSource(
    source: BenchmarkSourceId,
    refresh: boolean,
    nowMs: number,
    fetchedAtCandidates: number[],
  ): Promise<void> {
    const cached = this.cache.get(source);
    if (!refresh && cached && nowMs - cached.at < this.ttlMs) return;
    // Read the raw key once: used for the AA header and for redacting errors.
    const rawKey = source === "artificial_analysis" ? await this.secretStore.get(BENCHMARK_AA_KEY_REF) : null;
    const keyConfigured = rawKey !== null && rawKey.trim() !== "";
    try {
      const { models, fetchedAt } = await this.fetchSource(source, keyConfigured, rawKey);
      this.cache.set(source, {
        at: fetchedAt,
        models,
        status: {
          source,
          ok: true,
          requiresKey: source === "artificial_analysis",
          keyConfigured,
          fetchedAt,
          modelCount: models.length,
          error: null,
        },
      });
      fetchedAtCandidates.push(fetchedAt);
    } catch (e: unknown) {
      // Never fail the whole board for one source: degrade honestly.
      this.cache.set(source, {
        at: nowMs,
        models: [],
        status: {
          source,
          ok: false,
          requiresKey: source === "artificial_analysis",
          keyConfigured,
          fetchedAt: null,
          modelCount: 0,
          error: describeError(e, rawKey ? [rawKey, rawKey.trim()] : []),
        },
      });
      fetchedAtCandidates.push(nowMs);
    }
  }

  private async fetchSource(
    source: BenchmarkSourceId,
    keyConfigured: boolean,
    rawKey: string | null,
  ): Promise<{ models: BenchmarkModelRecord[]; fetchedAt: number }> {
    const fetchedAt = this.now();
    if (source === "artificial_analysis") {
      if (!keyConfigured || rawKey === null || rawKey.trim() === "") {
        throw new Error("no Artificial Analysis API key configured — add one via the Benchmarks API Key dialog");
      }
      const payload = await this.fetchJson(ARTIFICIAL_ANALYSIS_MODELS_URL, { "x-api-key": rawKey.trim() });
      return { models: parseArtificialAnalysisModels(payload, fetchedAt), fetchedAt };
    }
    const payload = await this.fetchJson(OPENROUTER_MODELS_URL, {});
    return { models: parseOpenRouterModels(payload, fetchedAt), fetchedAt };
  }

  private async fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
    let res: BenchmarkFetchResponse;
    try {
      res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (e: unknown) {
      throw e instanceof Error ? e : new Error(String(e));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    const text = await readBodyText(res);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`invalid JSON from ${new URL(url).host}`);
    }
  }
}
