# Enterprise Code Symbol Index & Repo-Map MCP — Blueprint

> **Status:** Phase 1 implemented and verified (`pnpm -r build`, `pnpm -r typecheck`, `pnpm test` green — 47 devtools tools / 84 total wired)
> **Base commit:** `main` @ `3ffae5d`  
> **Scope:** General-purpose, multi-language, token-budgeted **code symbol index MCP** inside Noodlecup (`noodlecup-devtools` `42 → 47` tools), designed for **any** repository from small apps to enterprise monorepos (50k–500k+ files).

---

## 1. Goals, Non-Goals & Core Invariants

### Goals
1. **Cut agent traversal token cost** by replacing repeated `grep` + full `read_file` calls with pull-based, strictly token-budgeted MCP lookups (`~50–150` tokens per search) and `O(1)` byte-sliced `symbol_read`.
2. **Prevent duplication:** let agents verify whether a helper, hook, component, or route already exists before writing a new one.
3. **Enterprise-ready architecture from Day 1:**
   - **Disposable per-project SQLite WAL index** (`<NOODLECUP_HOME>/indexes/<projectId>.db`) — completely isolated from `noodlecup.db` (zero write contention with live threads/events, zero vacuum bloat, instant delete/rebuild).
   - **Pluggable `CodeIndexBackend` & `SymbolParser` interfaces** so Phase 2/3 (`tree-sitter` WASM, SCIP, LSP, Zoekt, Tantivy) swap in with **zero** MCP contract changes.
   - **Incremental & non-blocking:** `mtime_ms` + `size_bytes` + SHA-256 `content_hash` gating; batched SQLite transactions (50 files/tx) inside a background worker/chunked runner so the Fastify event loop never blocks (lesson from session-importer freeze).
4. **Honest provenance & metrics (non-negotiable):**
   - Every symbol and edge records its exact `source` / `confidence`: `"ts-ast" | "tree-sitter" | "regex-heuristic" | "scip" | "lsp"`. Never claim regex heuristics are compiler-exact.
   - `doc_summary` comes strictly from real JSDoc/docstring/leading comments (`null` when absent — zero LLM-fabricated descriptions).
   - Token estimates are always labeled approximate (`~`, chars/4 heuristic).
   - `index_status` reports honest freshness (`"idle" | "indexing" | "current" | "stale" | "error"`).

### Non-Goals (Phase 1)
- No cloud egress, no external embedding APIs, no mandatory daemon (`tsserver`/`pyright`/Zoekt/Meilisearch).
- No modification to `noodlecup.db` migrations (main DB stays at `MIGRATION_018_SQL`; next unused main migration remains `MIGRATION_019_SQL`).
- No Plan A/B wiring changes (`ops-routes`, `webhook-routes`, `tool-profiles`, `PreviewAnnotationsOverlay`).
- Do **not** touch held branches `mobile` (`c2cf985`) or `e4d1c47` (`thr_gtm3474ty8`).
- No auto-injection of the index into system prompts — tools are **strictly pull-based**.

---

## 2. Existing Building Blocks to Reuse (Zero Duplication)

- **`apps/server/src/runtime/project-graph.ts`** — reuse `PROJECT_GRAPH_SKIP_DIRS`, `PROJECT_GRAPH_SKIP_BASENAMES`, `isIgnoredGraphPath` (and follow its strict root-containment + `realpathSync` symlink-escape protection). Extract/export any tiny shared helper only if needed — do **not** duplicate ignore/skip lists or security checks.
- **`packages/db/`** — **zero SQL outside `packages/db/`**. Put the per-project index DB schema, migrations, and synchronous repositories in `packages/db/src/code-index.ts` (exported from `packages/db/src/index.ts`), using Node stdlib `node:sqlite` `DatabaseSync` + `WAL` + **`fts5`** (verified supported in this runtime).
- **`packages/domain/`** — put Zod schemas, literal unions, and shared contracts in `packages/domain/src/code-index.ts` (exported from `packages/domain/src/index.ts`).
- **`typescript` (`^5.8.0`)** — already in root `package.json`; use its AST API for exact TS/JS/TSX/JSX parsing in Phase 1 (zero new dependencies, zero native addon risk on Node 26). **Desktop ESM packaging invariant:** `typescript` is CommonJS and references `__filename` at module load, so it MUST stay in `external` in `apps/desktop/scripts/build.mjs` (`main.mjs` & `devtools-mcp-server.js`), be declared in `apps/desktop/package.json` `dependencies`, and be unpacked in `electron-builder.json` `asarUnpack` (same rule as `playwright-core`).
- **`apps/server/src/runtime/devtools-mcp-server.ts` & `internal-mcp-bridge.ts`** — attach the 5 new tools following the exact `graph_overview` / `graph_context` pattern.
- **`apps/console/src/lib/uiGuideHarness.ts` (+ `.test.ts`)** — sync the built-in devtools catalog in the **same commit** (`42 → 47` tools; total wired `79 → 84`).

---

## 3. Architecture Overview

```mermaid
flowchart LR
  Agent["Agent / LLM"] -->|"pull MCP calls (tokenBudget)"| Bridge["POST /internal/mcp/devtools"]
  Bridge --> Handler["DevtoolsMcpHandler (+5 tools)"]
  Handler --> Service["CodeIndexService (per-project manager)"]
  Service --> Backend["CodeIndexBackend interface"]
  Backend --> SQLite["Tier 1: SqliteCodeIndex (packages/db)"]
  SQLite --> IndexDB["<NOODLECUP_HOME>/indexes/<projectId>.db (WAL + FTS5)"]
  Service --> Runner["Incremental Worker / Chunked Indexer (50 files/tx)"]
  Runner --> Cont["project-graph ignore + containment + secret filter"]
  Runner --> Parsers["SymbolParser registry"]
  Parsers --> TS["TS/JS/TSX AST (typescript compiler API)"]
  Parsers --> Poly["Polyglot baseline (py/go/rs/java/c/cpp — regex-heuristic)"]
  Parsers --> Future["Phase 2+: Tree-sitter WASM / SCIP / LSP"]
```

### Tiered Scaling Strategy
| Tier | Backend | Scale | Phase |
|---|---|---|---|
| **Tier 1 (Default built-in)** | Per-project SQLite WAL (`code_files`, `code_symbols`, `code_edges`, FTS5 identifier + optional trigram) | Up to **~50k files / ~500k symbols** | **Phase 1 (build now)** |
| **Tier 2 (Optional adapter)** | Tree-sitter WASM grammars + **SCIP** importer (`Apache-2.0`) + **LSP** bridge | Large polyglot typed monorepos (compiler-exact refs) | Phase 2 (interface seam in Phase 1) |
| **Tier 3 (Optional mega-repo)** | **Zoekt** (`Apache-2.0`) or **Tantivy** (`MIT`) | **50k–1M+ files**, multi-repo orgs | Phase 3 (future) |

---

## 4. Storage Schema (`packages/db/src/code-index.ts`)

Opened at `<NOODLECUP_HOME>/indexes/<safeProjectId>.db` (sanitize `projectId` strictly against path traversal — allow `[a-zA-Z0-9_-]`, fallback to SHA-256 hex digest if needed; create parent directory with `{ recursive: true }`; enable `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`).

Track schema version internally in `code_index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)` so incompatible schema upgrades wipe and rebuild the disposable index cleanly instead of failing.

### Tables
1. **`code_files`** (incremental staleness gate)
   - `path TEXT PRIMARY KEY` (project-relative POSIX path)
   - `language TEXT NOT NULL`
   - `size_bytes INTEGER NOT NULL`
   - `mtime_ms INTEGER NOT NULL`
   - `content_hash TEXT NOT NULL` (SHA-256 hex)
   - `indexed_at INTEGER NOT NULL` (epoch ms)
   - `parse_error TEXT` (nullable — honest error capture)

2. **`code_symbols`** (fast exact / prefix / file / kind lookups via B-tree)
   - `id TEXT PRIMARY KEY` (deterministic hash of `file_path:kind:qualified_name:start_line`)
   - `file_path TEXT NOT NULL REFERENCES code_files(path) ON DELETE CASCADE`
   - `name TEXT NOT NULL`
   - `name_tokens TEXT NOT NULL` (split identifier tokens: `getUserById` → `get user by id`)
   - `qualified_name TEXT NOT NULL` (e.g. `DevtoolsMcpHandler.callTool`)
   - `kind TEXT NOT NULL` (`function | component | hook | class | method | interface | type | enum | const | route`)
   - `exported INTEGER NOT NULL DEFAULT 0`
   - `start_line INTEGER NOT NULL` (1-indexed)
   - `end_line INTEGER NOT NULL` (1-indexed, inclusive)
   - `byte_start INTEGER NOT NULL` (0-indexed UTF-8 byte offset)
   - `byte_end INTEGER NOT NULL` (exclusive UTF-8 byte offset — `O(1)` body slicing)
   - `signature TEXT NOT NULL` (single-line truncated to ≤ 180 chars)
   - `doc_summary TEXT` (first meaningful line of real JSDoc/docstring/comment, ≤ 200 chars, else `NULL`)
   - `parent_id TEXT` (nullable)
   - `source TEXT NOT NULL` (`ts-ast | tree-sitter | regex-heuristic | scip | lsp`)
   - **Indexes:** `idx_code_symbols_name(name)`, `idx_code_symbols_kind_exp(kind, exported)`, `idx_code_symbols_file(file_path)`

3. **`code_edges`** (callers / callees / renders / imports / inheritance)
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `from_id TEXT NOT NULL REFERENCES code_symbols(id) ON DELETE CASCADE`
   - `to_name TEXT NOT NULL`
   - `to_symbol_id TEXT` (nullable — resolved best-effort when unique/same-file/imported)
   - `kind TEXT NOT NULL` (`calls | renders | imports | extends | implements`)
   - `confidence TEXT NOT NULL` (`ast | scip | lsp | heuristic`)
   - `file_path TEXT NOT NULL REFERENCES code_files(path) ON DELETE CASCADE`
   - `line INTEGER NOT NULL`
   - **Indexes:** `idx_code_edges_from(from_id)`, `idx_code_edges_to_name(to_name)`, `idx_code_edges_to_id(to_symbol_id)`, `idx_code_edges_file(file_path)`

4. **`code_symbols_fts`** (BM25 ranked identifier + signature + doc search)
   - `CREATE VIRTUAL TABLE IF NOT EXISTS code_symbols_fts USING fts5(symbol_id UNINDEXED, name, name_tokens, qualified_name, signature, doc_summary, file_path, tokenize='unicode61');`
   - Synced inside the same per-file transaction (`DELETE FROM code_symbols_fts WHERE symbol_id IN (...)` or `file_path = ?`, then `INSERT`).

5. **`code_symbols_trigram`** (optional substring search — enabled when `trigramEnabled !== false`)
   - `CREATE VIRTUAL TABLE IF NOT EXISTS code_symbols_trigram USING fts5(symbol_id UNINDEXED, name, qualified_name, file_path, tokenize='trigram');`
   - Used as a fallback/augment when queries contain short fragments or substrings that word tokenization misses (queries ≥ 3 chars).

### Pure Helpers (in `packages/domain/src/code-index.ts`)
- `splitIdentifierTokens(raw: string): string` — handles `camelCase`, `PascalCase`, `snake_case`, `kebab-case`, `SCREAMING_SNAKE`, acronyms (`HTTPSServer` → `https server`), dots/slashes.
- `estimateTokens(text: string): number` — `Math.ceil(text.length / 4)` (honest `~` heuristic).
- `packWithinTokenBudget<T>(items: T[], format: (item: T) => string, budget: number): { lines: string[]; approxTokens: number; truncated: boolean }` — deterministic budget packing (top-K selection using score sort / bounded heap).
- `sanitizeProjectIndexKey(projectId: string): string` — strict safe filename derivation (no traversal).
- `CodeIndexBackend` interface & Zod schemas for all 5 MCP tool inputs/outputs.

---

## 5. Security, Ignore & Resource Guardrails

1. **Strict root containment:** every indexed file and every `symbol_read` path is validated with `realpathSync` against the project's canonical root — symlinks escaping the root are rejected and skipped.
2. **Secret-file exclusion (mandatory):** always skip `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `secrets.enc`, `credentials.json`, `.npmrc`, `id_rsa*`, `id_ed25519*` — even if not in `.gitignore`.
3. **Noise & DoS limits:**
   - Reuse `isIgnoredGraphPath` / `PROJECT_GRAPH_SKIP_DIRS` / `PROJECT_GRAPH_SKIP_BASENAMES` from `project-graph.ts`.
   - Respect `.gitignore` best-effort via `git ls-files --cached --others --exclude-standard` when inside a git repo (using `spawnSync("git", args, { cwd })`, zero shell interpolation), falling back to safe directory walk.
   - Skip binary files (NUL byte in first 4 KB) and minified files (avg line length > 500 chars on files > 4 KB).
   - Defaults: `MAX_FILE_BYTES = 512 * 1024`, `MAX_FILES = 20_000`, `MAX_SYMBOLS_PER_FILE = 500`, `BATCH_FILES_PER_TX = 50`.
   - Delete stale `code_files` rows when files disappear from disk (`ON DELETE CASCADE` removes symbols/edges; sync FTS rows explicitly).
4. **Zero cloud egress, zero SQL outside `packages/db/`.**

---

## 6. MCP Tool Contract (`noodlecup-devtools` — 42 → 47 tools)

All 5 tools derive their caller `projectId` / `projectRoot` using the exact same helper pattern as `graph_overview` / `graph_context` in `devtools-mcp-server.ts`.

| Tool | Inputs | Output (compact, honest) |
|---|---|---|
| **`symbol_search`** | `query` (required), `kind?`, `language?`, `pathPrefix?`, `exportedOnly?`, `maxResults?` (default 20, max 50), `tokenBudget?` (default 600, max 4000) | Exact + FTS5 BM25 + trigram fallback (when query ≥ 3 chars & sparse hits); returns compact lines `name \| kind \| file:start-end \| source \| sig \| doc` + `{ totalMatches, truncated, approxTokens, estimated: true, freshness }` |
| **`symbol_read`** | `id?` OR (`file` + `name`), `maxLines?` (default 200, max 500) | Reads **only** `byte_start..byte_end` from the real file (verifying hash/bounds; falls back cleanly with honest notice if file changed since indexing & triggers refresh of that single file). Includes line range, `source`, and `truncated` flag. |
| **`symbol_refs`** | `symbol` (name or `id`), `file?`, `direction?` (`"callers" \| "callees" \| "both"`, default `"both"`), `depth?` (1–2, default 1), `tokenBudget?` (default 800, max 4000) | BFS over `code_edges` capped by `depth` and `tokenBudget`; reports `confidence` per edge honestly (`ast` / `heuristic` / `scip` / `lsp`). |
| **`repo_map`** | `pathPrefix?`, `maxSymbolsPerFile?` (default 8), `tokenBudget?` (default 1200, max 6000) | Ranks files/exported symbols by in-degree (`code_edges` reference count) + export/doc signal using bounded top-K selection; outputs an Aider-style indented map strictly within `tokenBudget` (`estimated: true`). |
| **`index_status`** | *(none)* | `{ backend: "sqlite-fts5", state, projectId, filesIndexed, filesStale, symbolsCount, edgesCount, languages, dbBytes, lastIndexedAt, lastError, skippedCount }` |

*Auto-index behavior on first tool call:* if the project has never been indexed, trigger an initial incremental index (bounded/chunked so small/medium repos complete immediately; if `files > 2000` or exceeding a short deadline, return partial honest `state: "indexing"` while continuing in the background).

---

## 7. File Plan (Phase 1 — Clean, Minimal, Zero Overlap)

1. **`packages/domain/src/code-index.ts`** (+ `code-index.test.ts`, re-export from `packages/domain/src/index.ts`)
   - Schemas, types, `splitIdentifierTokens`, `estimateTokens`, `packWithinTokenBudget`, `sanitizeProjectIndexKey`, `CodeIndexBackend` interface.
2. **`packages/db/src/code-index.ts`** (+ `code-index.test.ts`, re-export from `packages/db/src/index.ts`)
   - `openCodeIndexDb(dbPath)`, schema versioning via `code_index_meta`, `CodeIndexRepository` (upsert file batch tx, delete removed files, exact/FTS5/trigram search, `symbol_refs` edge lookup, `repo_map` ranked query, `getStats`, `close`, `reset`).
3. **`apps/server/src/runtime/code-index/`**:
   - `parsers.ts` (+ `parsers.test.ts`): `SymbolParser` interface + **TS/JS/TSX/JSX AST parser** (`typescript` compiler API: functions, exported arrow functions, React components/hooks, classes, methods, interfaces, types, enums, Fastify/Express route registrations, real JSDoc, calls/renders/imports/extends/implements edges, exact UTF-8 byte offsets) + **polyglot baseline parser** (`python`, `go`, `rust`, `java`, `c`, `cpp`, `csharp`, honestly tagged `regex-heuristic`).
   - `scanner.ts` (+ `scanner.test.ts`): project file discovery reusing `project-graph.ts` ignore rules + `.gitignore` (`spawnSync("git", ...)`), symlink/root-containment checks, secret-path filter, binary/minified detector.
   - `service.ts` (+ `service.test.ts`): `CodeIndexService` managing per-project `CodeIndexRepository` instances under `<NOODLECUP_HOME>/indexes/`, incremental `(mtime_ms, size_bytes, content_hash)` diffing, 50-file batched transactions, chunked yielding (non-blocking event loop), single-file refresh for `symbol_read` staleness, byte-slice reader, `symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status`, clean `closeAll()` shutdown.
4. **MCP & UI Guide wiring**:
   - `apps/server/src/runtime/devtools-mcp-server.ts` (+ `devtools-mcp-server.test.ts`): add the 5 tools (`symbol_search`, `symbol_read`, `symbol_refs`, `repo_map`, `index_status`) and `codeIndexService?` on `DevtoolsMcpContext`.
   - `apps/server/src/runtime/internal-mcp-bridge.ts`: pass `codeIndexService` into `DevtoolsMcpHandler`.
   - `apps/server/src/app.ts`: instantiate `CodeIndexService` once with `noodlecupHome`, wire to the internal bridge, and call `closeAll()` in shutdown hook.
   - `apps/console/src/lib/uiGuideHarness.ts` (+ `.test.ts`): add the 5 new devtools tool entries (`42 → 47` tools; total `79 → 84`).

---

## 8. Verification Gate (Mandatory Before Finishing)

- Unit + integration tests covering:
  - `splitIdentifierTokens`, `packWithinTokenBudget`, `sanitizeProjectIndexKey` (`packages/domain`).
  - Per-project SQLite WAL + FTS5 + trigram + cascade delete + stale file removal + schema-version wipe/rebuild (`packages/db`).
  - TS/JS/TSX AST parsing (functions, components, hooks, routes, methods, JSDoc, byte-offset round-trip, calls/renders edges) + polyglot baseline marked `regex-heuristic`.
  - Security: symlink escape rejected, `.env`/`.pem`/`.key`/`secrets.enc` skipped, binaries/minified skipped.
  - Incremental re-index: unchanged files skipped (`mtime` + hash), modified file updated atomically, deleted file removed from `code_files`/`code_symbols`/`code_edges`/`code_symbols_fts`/`code_symbols_trigram`.
  - End-to-end MCP handler calls for all 5 tools + `uiGuideHarness.test.ts` parity (`47` devtools tools).
- Run `pnpm -r build && pnpm -r typecheck && pnpm test` — report exact counts and any pre-existing flakes honestly.
- Update `docs/code-symbol-index-mcp-blueprint.md` header status if complete (do **not** run destructive git operations, do **not** touch held branches, do **not** push).

---

## 9. Phase 2 / Phase 3 (Deferred — Out of Scope Now)
- **Phase 2:** `tree-sitter` WASM polyglot AST grammars, live `fs.watch` / `git diff` delta watcher, PageRank iterative centrality, **SCIP** (`Apache-2.0`) compiler-exact index importer.
- **Phase 3:** Opt-in **LSP** enrichment adapter, **Zoekt** (`Apache-2.0`) / **Tantivy** (`MIT`) mega-repo backend, optional local hybrid vector reranker.
