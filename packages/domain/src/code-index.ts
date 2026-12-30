/**
 * Code Symbol Index & Repo-Map MCP contracts (blueprint
 * docs/code-symbol-index-mcp-blueprint.md §4/§6): Zod schemas, literal
 * unions, resource limits, and pure helpers shared by the per-project SQLite
 * backend (`packages/db/src/code-index.ts`), the parsers/scanner/service
 * (`apps/server/src/runtime/code-index/`), and the 5 pull-based MCP tools.
 *
 * Honesty invariants (blueprint §1): every symbol/edge records its exact
 * `source` / `confidence` (regex heuristics are NEVER claimed compiler-exact),
 * `doc_summary` comes strictly from real comments (`null` when absent), and
 * token estimates are always labeled approximate (`estimated: true`).
 */
import { z } from "zod";

/** Bump when the per-project index schema changes incompatibly; a mismatch wipes and rebuilds the disposable DB. */
export const CODE_INDEX_SCHEMA_VERSION = "1";

// ---------------------------------------------------------------------------
// Literal unions
// ---------------------------------------------------------------------------

/** Symbol kinds (`route` = Fastify/Express-style `METHOD /path` registrations). */
export const CodeSymbolKindSchema = z.enum([
  "function",
  "component",
  "hook",
  "class",
  "method",
  "interface",
  "type",
  "enum",
  "const",
  "route",
]);
export type CodeSymbolKind = z.infer<typeof CodeSymbolKindSchema>;

/** Edge kinds: callers/callees (`calls`), JSX (`renders`), module (`imports`), inheritance. */
export const CodeEdgeKindSchema = z.enum(["calls", "renders", "imports", "extends", "implements"]);
export type CodeEdgeKind = z.infer<typeof CodeEdgeKindSchema>;

/**
 * Extraction provenance. `ts-ast` = exact TypeScript compiler API parse;
 * `regex-heuristic` = polyglot line-based baseline (Python/Go/Rust/Java/C/C++/C#)
 * — never presented as compiler-exact.
 */
export const CodeSymbolSourceSchema = z.enum(["ts-ast", "tree-sitter", "regex-heuristic", "scip", "lsp"]);
export type CodeSymbolSource = z.infer<typeof CodeSymbolSourceSchema>;

/** Edge confidence. `ast` pairs with `ts-ast`, `heuristic` with `regex-heuristic`. */
export const CodeEdgeConfidenceSchema = z.enum(["ast", "scip", "lsp", "heuristic"]);
export type CodeEdgeConfidence = z.infer<typeof CodeEdgeConfidenceSchema>;

/** Honest freshness reported by `index_status` / tool outputs. */
export const CodeIndexStateSchema = z.enum(["idle", "indexing", "current", "stale", "error"]);
export type CodeIndexState = z.infer<typeof CodeIndexStateSchema>;

// ---------------------------------------------------------------------------
// Resource limits (blueprint §5.3) — shared defaults, service may lower them
// ---------------------------------------------------------------------------

export const CODE_INDEX_MAX_FILE_BYTES = 512 * 1024;
export const CODE_INDEX_MAX_FILES = 20_000;
export const CODE_INDEX_MAX_SYMBOLS_PER_FILE = 500;
export const CODE_INDEX_BATCH_FILES_PER_TX = 50;
/** First N bytes sniffed for NUL when deciding a file is binary. */
export const CODE_INDEX_BINARY_PROBE_BYTES = 4096;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Split an identifier into lowercase search tokens: `camelCase`,
 * `PascalCase`, `snake_case`, `kebab-case`, `SCREAMING_SNAKE`, acronyms
 * (`HTTPSServer` → `https server`), and dot/slash-qualified paths.
 * Returns tokens joined by single spaces ("" when nothing survives).
 */
export function splitIdentifierTokens(raw: string): string {
  const cleaned = raw.replace(/[-._/\\]+/g, " ").trim();
  if (!cleaned) return "";
  const words: string[] = [];
  for (const chunk of cleaned.split(/\s+/)) {
    for (const word of splitCamelChunk(chunk)) words.push(word);
  }
  return words
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase())
    .join(" ");
}

function isAsciiUpper(c: string): boolean {
  return c >= "A" && c <= "Z";
}
function isAsciiLowerOrDigit(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "0" && c <= "9");
}

function splitCamelChunk(chunk: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < chunk.length; i += 1) {
    const c = chunk[i]!;
    const prev = i > 0 ? chunk[i - 1]! : undefined;
    const next = i + 1 < chunk.length ? chunk[i + 1]! : undefined;
    if (isAsciiUpper(c) && cur.length > 0) {
      const prevIsUpper = prev !== undefined && isAsciiUpper(prev);
      const nextIsLower = next !== undefined && next >= "a" && next <= "z";
      if (!prevIsUpper || nextIsLower) {
        // Word start (camel boundary) or acronym→word boundary (HTTPSServer → HTTPS|Server).
        out.push(cur);
        cur = c;
        continue;
      }
    }
    cur += c;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** Honest approximate token count (~ chars/4 heuristic, always labeled estimated). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Deterministic budget packing: formats items in the given (already ranked)
 * order, stopping at the first line that would overflow `budget` tokens.
 * `truncated: true` reports that remaining ranked items were dropped.
 */
export function packWithinTokenBudget<T>(
  items: readonly T[],
  format: (item: T) => string,
  budget: number,
): { lines: string[]; approxTokens: number; truncated: boolean } {
  const maxTokens = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : 0;
  const lines: string[] = [];
  let approxTokens = 0;
  let truncated = false;
  for (const item of items) {
    const line = format(item);
    const cost = estimateTokens(line);
    if (approxTokens + cost > maxTokens) {
      truncated = true;
      break;
    }
    lines.push(line);
    approxTokens += cost;
  }
  return { lines, approxTokens, truncated };
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronous UTF-8 SHA-256 hex digest (pure JS so `@noodlecup/domain` stays browser/extension safe). */
function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
}

/**
 * Strictly safe per-project index filename stem: `[a-zA-Z0-9_-]{1,64}` passes
 * through unchanged; anything else (path separators, traversal, unicode,
 * empty, or over-long) falls back to the SHA-256 hex digest of the raw id.
 */
export function sanitizeProjectIndexKey(projectId: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(projectId)) return projectId;
  return sha256Hex(projectId);
}

/** Deterministic symbol id: 32 hex chars of `file\0kind\0qualifiedName\0startLine`. */
export function makeSymbolId(filePath: string, kind: string, qualifiedName: string, startLine: number): string {
  return sha256Hex(`${filePath}\u0000${kind}\u0000${qualifiedName}\u0000${startLine}`).slice(0, 32);
}

/** Collapse internal whitespace and truncate a single-line signature to ≤ `max` chars. */
export function truncateSignature(text: string, max = 180): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/** First meaningful line of a real doc comment, ≤ 200 chars; null when nothing real. */
export function firstDocLine(commentText: string, max = 200): string | null {
  for (const rawLine of commentText.split(/\r?\n/)) {
    let line = rawLine.trim();
    line = line.replace(/^\/\*+/, "").replace(/\*+\/$/, "").trim();
    line = line.replace(/^\*+\s?/, "").trim();
    line = line.replace(/^\/\/+\s?/, "").trim();
    if (!line) continue;
    if (line.startsWith("@")) continue; // JSDoc tags are not prose
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mandatory secret-file exclusions (blueprint §5.2) — never indexed, ever
// ---------------------------------------------------------------------------

const SECRET_BASENAME_RES: readonly RegExp[] = [
  /^\.env$/, // .env (except .env.example handled below)
  /^\.env\..+/, // .env.local, .env.production, …
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /\.keystore$/i,
  /^secrets\.enc$/i,
  /^credentials\.json$/i,
  /^\.npmrc$/,
  /^id_rsa/i,
  /^id_ed25519/i,
];

/** True when a project-relative path must never be indexed (credential material). */
export function isSecretIndexPath(relPath: string): boolean {
  const base = relPath.replace(/\\/g, "/").split("/").pop() ?? "";
  if (!base) return false;
  if (/^\.env\.example$/i.test(base)) return false; // documented key names only
  for (const re of SECRET_BASENAME_RES) {
    if (re.test(base)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Parser output contracts (produced by apps/server parsers, consumed by the db backend)
// ---------------------------------------------------------------------------

/** One extracted symbol with exact ranges (byte offsets are UTF-8, 0-indexed). */
export const CodeIndexParsedSymbolSchema = z.object({
  id: z.string(),
  name: z.string(),
  qualifiedName: z.string(),
  kind: CodeSymbolKindSchema,
  exported: z.boolean(),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  byteStart: z.number().int().min(0),
  byteEnd: z.number().int().min(0),
  signature: z.string(),
  docSummary: z.string().nullable(),
  parentId: z.string().nullable(),
  source: CodeSymbolSourceSchema,
});
export type CodeIndexParsedSymbol = z.infer<typeof CodeIndexParsedSymbolSchema>;

/** One candidate edge; `to_symbol_id` is resolved best-effort by the backend. */
export const CodeIndexParsedEdgeSchema = z.object({
  fromId: z.string(),
  toName: z.string(),
  toSymbolId: z.string().nullable(),
  kind: CodeEdgeKindSchema,
  confidence: CodeEdgeConfidenceSchema,
  line: z.number().int().min(1),
});
export type CodeIndexParsedEdge = z.infer<typeof CodeIndexParsedEdgeSchema>;

/** Parser result for one file (parseError is honest, null on clean parse). */
export interface CodeIndexParsedFile {
  symbols: CodeIndexParsedSymbol[];
  edges: CodeIndexParsedEdge[];
  parseError: string | null;
}

/** Backend-agnostic parser interface (Phase 2 swaps in tree-sitter/SCIP/LSP). */
export interface SymbolParser {
  readonly id: string;
  readonly languages: readonly string[];
  parse(input: { path: string; language: string; content: string }): CodeIndexParsedFile;
}

/** One file batch for `CodeIndexBackend.upsertFiles` (50 files/tx by default). */
export interface CodeIndexFileUpsert {
  path: string;
  language: string;
  sizeBytes: number;
  mtimeMs: number;
  contentHash: string;
  parseError: string | null;
  symbols: CodeIndexParsedSymbol[];
  edges: CodeIndexParsedEdge[];
}

/**
 * Pluggable storage seam (blueprint §3 Tier table): Phase 1 ships the SQLite
 * FTS5 backend; Phase 2/3 backends implement the same contract with zero MCP
 * contract changes.
 */
/** Stored meta for one indexed file (staleness gate row). */
export interface CodeIndexFileMeta {
  path: string;
  language: string;
  sizeBytes: number;
  mtimeMs: number;
  contentHash: string;
  indexedAt: number;
}

export interface CodeIndexBackend {
  readonly backendId: string;
  upsertFiles(files: readonly CodeIndexFileUpsert[]): void;
  touchFile(path: string, mtimeMs: number, sizeBytes: number): void;
  deleteFiles(paths: readonly string[]): void;
  getFileMeta(path: string): { path: string; language: string; sizeBytes: number; mtimeMs: number; contentHash: string; indexedAt: number } | null;
  listFiles(): Array<{ path: string; language: string; sizeBytes: number; mtimeMs: number; contentHash: string; indexedAt: number }>;
  searchSymbols(opts: {
    query: string;
    kind?: CodeSymbolKind;
    language?: string;
    pathPrefix?: string;
    exportedOnly?: boolean;
    limit: number;
    trigramEnabled: boolean;
  }): { matches: CodeSymbolRecord[]; totalMatches: number; truncated: boolean };
  getSymbol(id: string): CodeSymbolRecord | null;
  /** Best-effort name lookup; `filePath` narrows to the same file first. */
  getSymbolByName(name: string, filePath?: string): CodeSymbolRecord | null;
  edgesFrom(symbolIds: readonly string[]): CodeEdgeRecord[];
  edgesTo(symbolIds: readonly string[], names?: readonly string[]): CodeEdgeRecord[];
  repoMapRows(opts: { pathPrefix?: string; limit: number }): CodeRepoMapRow[];
  getStats(): {
    filesIndexed: number;
    symbolsCount: number;
    edgesCount: number;
    languages: string[];
    lastIndexedAt: number | null;
    lastError: string | null;
    skippedCount: number;
  };
  setMeta(key: string, value: string): void;
  getMeta(key: string): string | null;
  close(): void;
  /** Drop and recreate all tables (schema-version wipe / explicit rebuild). */
  reset(): void;
}

// ---------------------------------------------------------------------------
// Stored record schemas (row shapes returned by the backend)
// ---------------------------------------------------------------------------

export const CodeSymbolRecordSchema = z.object({
  id: z.string(),
  filePath: z.string(),
  name: z.string(),
  nameTokens: z.string(),
  qualifiedName: z.string(),
  kind: CodeSymbolKindSchema,
  exported: z.boolean(),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  byteStart: z.number().int().min(0),
  byteEnd: z.number().int().min(0),
  signature: z.string(),
  docSummary: z.string().nullable(),
  parentId: z.string().nullable(),
  source: CodeSymbolSourceSchema,
});
export type CodeSymbolRecord = z.infer<typeof CodeSymbolRecordSchema>;

export const CodeEdgeRecordSchema = z.object({
  id: z.number(),
  fromId: z.string(),
  toName: z.string(),
  toSymbolId: z.string().nullable(),
  kind: CodeEdgeKindSchema,
  confidence: CodeEdgeConfidenceSchema,
  filePath: z.string(),
  line: z.number().int().min(1),
});
export type CodeEdgeRecord = z.infer<typeof CodeEdgeRecordSchema>;

/** Ranked row for the Aider-style `repo_map` (in-degree = real reference count). */
export interface CodeRepoMapRow {
  filePath: string;
  id: string;
  name: string;
  kind: CodeSymbolKind;
  exported: boolean;
  startLine: number;
  endLine: number;
  signature: string;
  docSummary: string | null;
  source: CodeSymbolSource;
  inDegree: number;
}

// ---------------------------------------------------------------------------
// MCP tool input schemas (blueprint §6) — the devtools handler validates with these
// ---------------------------------------------------------------------------

export const SymbolSearchInputSchema = z.object({
  query: z.string().min(1).max(200),
  kind: CodeSymbolKindSchema.optional(),
  language: z.string().min(1).max(40).optional(),
  pathPrefix: z.string().min(1).max(300).optional(),
  exportedOnly: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
  tokenBudget: z.number().int().min(50).max(4000).optional(),
});
export type SymbolSearchInput = z.infer<typeof SymbolSearchInputSchema>;

export const SymbolReadInputSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    file: z.string().min(1).max(300).optional(),
    name: z.string().min(1).max(200).optional(),
    maxLines: z.number().int().min(1).max(500).optional(),
  })
  .refine((v) => typeof v.id === "string" || (typeof v.file === "string" && typeof v.name === "string"), {
    message: 'symbol_read requires "id" or both "file" and "name"',
  });
export type SymbolReadInput = z.infer<typeof SymbolReadInputSchema>;

export const SymbolRefsInputSchema = z.object({
  symbol: z.string().min(1).max(200),
  file: z.string().min(1).max(300).optional(),
  direction: z.enum(["callers", "callees", "both"]).optional(),
  depth: z.number().int().min(1).max(2).optional(),
  tokenBudget: z.number().int().min(50).max(4000).optional(),
});
export type SymbolRefsInput = z.infer<typeof SymbolRefsInputSchema>;

export const RepoMapInputSchema = z.object({
  pathPrefix: z.string().min(1).max(300).optional(),
  maxSymbolsPerFile: z.number().int().min(1).max(20).optional(),
  tokenBudget: z.number().int().min(100).max(6000).optional(),
});
export type RepoMapInput = z.infer<typeof RepoMapInputSchema>;

export const IndexStatusInputSchema = z.object({});
export type IndexStatusInput = z.infer<typeof IndexStatusInputSchema>;
