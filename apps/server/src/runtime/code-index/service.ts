/**
 * CodeIndexService (blueprint §7.3): per-project manager for the disposable
 * SQLite symbol index under `<NOODLECUP_HOME>/indexes/`. Incremental
 * `(mtime_ms, size_bytes, content_hash)` diffing, 50-file batched
 * transactions, event-loop-yielding chunked runs (small/medium repos finish
 * inside the sync deadline; larger ones continue in the background with an
 * honest `indexing` state), single-file refresh for `symbol_read` staleness,
 * byte-sliced reads, and a clean `closeAll()` shutdown.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import {
  CODE_INDEX_BATCH_FILES_PER_TX,
  CODE_INDEX_MAX_FILES,
  packWithinTokenBudget,
  sanitizeProjectIndexKey,
  type CodeIndexBackend,
  type CodeIndexFileUpsert,
  type CodeIndexState,
  type CodeSymbolRecord,
  type RepoMapInput,
  type SymbolReadInput,
  type SymbolRefsInput,
  type SymbolSearchInput,
} from "@noodlecup/domain";
import {
  CODE_INDEX_META_LAST_ERROR_KEY,
  CODE_INDEX_META_SKIPPED_COUNT_KEY,
  openCodeIndexDb,
  type CodeIndexRepository,
} from "@noodlecup/db";
import { discoverProjectFiles, languageForPath, vetFileContent, type ScanCandidate } from "./scanner.js";
import { getParserForLanguage } from "./parsers.js";

const yieldToEventLoop = (): Promise<void> => new Promise((r) => setImmediate(r));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface CodeIndexServiceOptions {
  noodlecupHome: string;
  /** Disable the optional trigram table (default: enabled). */
  trigramEnabled?: boolean;
  maxFiles?: number;
  /** Sync budget for the initial index on first tool call (default 1500 ms). */
  syncDeadlineMs?: number;
  batchSize?: number;
}

export interface IndexRunStats {
  filesScanned: number;
  filesParsed: number;
  filesUnchanged: number;
  filesTouched: number;
  filesDeleted: number;
  filesSkipped: number;
  symbolsIndexed: number;
  scanTruncated: boolean;
}

export interface IndexRunResult {
  state: CodeIndexState;
  stats: IndexRunStats;
}

interface ProjectState {
  status: CodeIndexState;
  lastError: string | null;
  lastIndexedAt: number | null;
  indexing: boolean;
}

function emptyStats(): IndexRunStats {
  return {
    filesScanned: 0,
    filesParsed: 0,
    filesUnchanged: 0,
    filesTouched: 0,
    filesDeleted: 0,
    filesSkipped: 0,
    symbolsIndexed: 0,
    scanTruncated: false,
  };
}

export class CodeIndexService {
  private readonly repos = new Map<string, CodeIndexRepository>();
  private readonly states = new Map<string, ProjectState>();
  private readonly runs = new Map<string, Promise<IndexRunResult>>();
  private closed = false;
  private readonly trigramEnabled: boolean;
  private readonly maxFiles: number;
  private readonly syncDeadlineMs: number;
  private readonly batchSize: number;

  constructor(private readonly opts: CodeIndexServiceOptions) {
    this.trigramEnabled = opts.trigramEnabled !== false;
    this.maxFiles = opts.maxFiles ?? CODE_INDEX_MAX_FILES;
    this.syncDeadlineMs = opts.syncDeadlineMs ?? 1500;
    this.batchSize = opts.batchSize ?? CODE_INDEX_BATCH_FILES_PER_TX;
  }

  /** `<home>/indexes/<safeProjectId>.db` — projectId sanitized against traversal. */
  resolveDbPath(projectId: string): string {
    return join(this.opts.noodlecupHome, "indexes", `${sanitizeProjectIndexKey(projectId)}.db`);
  }

  getRepository(projectId: string): CodeIndexRepository {
    if (this.closed) throw new Error("CodeIndexService is closed");
    let repo = this.repos.get(projectId);
    if (!repo) {
      repo = openCodeIndexDb(this.resolveDbPath(projectId), { trigramEnabled: this.trigramEnabled });
      this.repos.set(projectId, repo);
    }
    return repo;
  }

  hasIndex(projectId: string): boolean {
    return this.repos.has(projectId);
  }

  private stateFor(projectId: string): ProjectState {
    let st = this.states.get(projectId);
    if (!st) {
      st = { status: "idle", lastError: null, lastIndexedAt: null, indexing: false };
      this.states.set(projectId, st);
    }
    return st;
  }

  /** Honest freshness for tool outputs; triggers the initial index when never indexed. */
  async ensureIndexed(projectId: string, rootPath: string): Promise<CodeIndexState> {
    const st = this.stateFor(projectId);
    if (st.indexing || this.runs.has(projectId)) return "indexing";
    const repo = this.getRepository(projectId);
    if (repo.getStats().filesIndexed === 0 && st.lastIndexedAt === null) {
      const run = this.indexProject(projectId, rootPath);
      // Bounded first-call wait: small/medium repos finish immediately; larger
      // ones keep running in the background (honest "indexing").
      await Promise.race([run.catch(() => undefined), sleep(this.syncDeadlineMs)]);
      const cur = this.stateFor(projectId);
      return cur.indexing ? "indexing" : cur.status;
    }
    return st.status;
  }

  /** Single-flight incremental index run (awaits completion). */
  async indexProject(projectId: string, rootPath: string): Promise<IndexRunResult> {
    const existing = this.runs.get(projectId);
    if (existing) return existing;
    const run = this.executeIndexRun(projectId, rootPath).finally(() => this.runs.delete(projectId));
    this.runs.set(projectId, run);
    return run;
  }

  private async executeIndexRun(projectId: string, rootPath: string): Promise<IndexRunResult> {
    if (this.closed) throw new Error("CodeIndexService is closed");
    const repo = this.getRepository(projectId);
    const st = this.stateFor(projectId);
    st.indexing = true;
    st.status = "indexing";
    const stats = emptyStats();
    try {
      const canonicalRoot = realpathSync(rootPath);
      const scan = discoverProjectFiles(canonicalRoot, { maxFiles: this.maxFiles });
      stats.filesScanned = scan.files.length;
      stats.scanTruncated = scan.truncated;
      const scanSkipped =
        scan.skipped.ignored +
        scan.skipped.secret +
        scan.skipped.notIndexable +
        scan.skipped.oversize +
        scan.skipped.symlinkEscape +
        scan.skipped.notFile;

      const existing = new Map(repo.listFiles().map((f) => [f.path, f]));
      const candidatePaths = new Set(scan.files.map((f) => f.relPath));
      const removals = [...existing.keys()].filter((p) => !candidatePaths.has(p));

      const changed: ScanCandidate[] = scan.files.filter((f) => {
        const ex = existing.get(f.relPath);
        return !ex || ex.mtimeMs !== f.mtimeMs || ex.sizeBytes !== f.sizeBytes;
      });
      stats.filesUnchanged = scan.files.length - changed.length;

      // Removed files first (cheap; cascades symbols/edges/fts).
      for (let i = 0; i < removals.length; i += this.batchSize) {
        const chunk = removals.slice(i, i + this.batchSize);
        repo.deleteFiles(chunk);
        stats.filesDeleted += chunk.length;
        await yieldToEventLoop();
      }

      const deadline = Date.now() + this.syncDeadlineMs;
      for (let i = 0; i < changed.length; i += this.batchSize) {
        const upserts: CodeIndexFileUpsert[] = [];
        for (const cand of changed.slice(i, i + this.batchSize)) {
          const vetted = vetFileContent(join(canonicalRoot, cand.relPath), cand.sizeBytes);
          if ("skip" in vetted) {
            stats.filesSkipped += 1;
            continue;
          }
          const contentHash = createHash("sha256").update(vetted.buffer).digest("hex");
          const ex = existing.get(cand.relPath);
          if (ex && ex.contentHash === contentHash) {
            repo.touchFile(cand.relPath, cand.mtimeMs, cand.sizeBytes);
            stats.filesTouched += 1;
            continue;
          }
          const parser = getParserForLanguage(cand.language);
          if (!parser) {
            stats.filesSkipped += 1;
            continue;
          }
          const parsed = parser.parse({ path: cand.relPath, language: cand.language, content: vetted.content });
          upserts.push({
            path: cand.relPath,
            language: cand.language,
            sizeBytes: cand.sizeBytes,
            mtimeMs: cand.mtimeMs,
            contentHash,
            parseError: parsed.parseError,
            symbols: parsed.symbols,
            edges: parsed.edges,
          });
          stats.filesParsed += 1;
          stats.symbolsIndexed += parsed.symbols.length;
        }
        if (upserts.length > 0) repo.upsertFiles(upserts);
        // Chunked yielding keeps the Fastify event loop responsive; past the
        // sync deadline add a small delay so background work stays polite.
        await yieldToEventLoop();
        if (Date.now() > deadline) await sleep(10);
      }

      st.status = "current";
      st.lastError = null;
      st.lastIndexedAt = Date.now();
      st.indexing = false;
      repo.setMeta(CODE_INDEX_META_SKIPPED_COUNT_KEY, String(stats.filesSkipped + scanSkipped));
      return { state: "current", stats };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      st.status = "error";
      st.lastError = message;
      st.indexing = false;
      try {
        repo.setMeta(CODE_INDEX_META_LAST_ERROR_KEY, message.slice(0, 500));
      } catch { /* keep the original error */ }
      return { state: "error", stats };
    }
  }

  /** Re-parse one file in place (used by symbol_read staleness fallback). */
  private refreshSingleFile(
    projectId: string,
    repo: CodeIndexBackend,
    canonicalRoot: string,
    relPath: string,
  ): void {
    const abs = join(canonicalRoot, relPath);
    let st;
    try {
      st = statSync(realpathSync(abs));
    } catch {
      repo.deleteFiles([relPath]); // file vanished
      return;
    }
    const vetted = vetFileContent(abs, st.size);
    if ("skip" in vetted) {
      repo.deleteFiles([relPath]); // no longer parseable source
      return;
    }
    const language = languageForPath(relPath) ?? "typescript";
    const parser = getParserForLanguage(language);
    if (!parser) return;
    const parsed = parser.parse({ path: relPath, language, content: vetted.content });
    repo.upsertFiles([
      {
        path: relPath,
        language,
        sizeBytes: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        contentHash: createHash("sha256").update(vetted.buffer).digest("hex"),
        parseError: parsed.parseError,
        symbols: parsed.symbols,
        edges: parsed.edges,
      },
    ]);
  }

  // ------------------------------------------------------------------ tools

  async symbol_search(
    projectId: string,
    rootPath: string,
    input: SymbolSearchInput,
  ): Promise<{
    ok: true;
    projectId: string;
    query: string;
    results: Array<{
      id: string;
      name: string;
      kind: string;
      file: string;
      startLine: number;
      endLine: number;
      exported: boolean;
      source: string;
      line: string;
    }>;
    totalMatches: number;
    truncated: boolean;
    approxTokens: number;
    estimated: true;
    freshness: CodeIndexState;
  }> {
    const freshness = await this.ensureIndexed(projectId, rootPath);
    const repo = this.getRepository(projectId);
    const tokenBudget = input.tokenBudget ?? 600;
    const maxResults = input.maxResults ?? 20;
    const { matches, totalMatches, truncated } = repo.searchSymbols({
      query: input.query,
      kind: input.kind,
      language: input.language,
      pathPrefix: input.pathPrefix,
      exportedOnly: input.exportedOnly === true,
      limit: maxResults,
      trigramEnabled: this.trigramEnabled,
    });
    const packed = packWithinTokenBudget(
      matches,
      (m) =>
        `${m.name} | ${m.kind} | ${m.filePath}:${m.startLine}-${m.endLine} | ${m.source} | ${m.signature}` +
        (m.docSummary ? ` | ${m.docSummary}` : ""),
      tokenBudget,
    );
    const kept = packed.truncated ? matches.slice(0, packed.lines.length) : matches;
    return {
      ok: true,
      projectId,
      query: input.query,
      results: kept.map((m, i) => ({
        id: m.id,
        name: m.name,
        kind: m.kind,
        file: m.filePath,
        startLine: m.startLine,
        endLine: m.endLine,
        exported: m.exported,
        source: m.source,
        line: packed.lines[i] ?? "",
      })),
      totalMatches,
      truncated: truncated || packed.truncated,
      approxTokens: packed.approxTokens,
      estimated: true,
      freshness,
    };
  }

  async symbol_read(
    projectId: string,
    rootPath: string,
    input: SymbolReadInput,
  ): Promise<{
    ok: true;
    projectId: string;
    id: string;
    file: string;
    name: string;
    kind: string;
    qualifiedName: string;
    source: string;
    startLine: number;
    endLine: number;
    byteStart: number;
    byteEnd: number;
    content: string;
    lineCount: number;
    totalLines: number;
    truncated: boolean;
    staleRefreshed?: true;
    freshness: CodeIndexState;
  }> {
    const freshness = await this.ensureIndexed(projectId, rootPath);
    const repo = this.getRepository(projectId);
    const canonicalRoot = realpathSync(rootPath);
    let symbol = input.id
      ? repo.getSymbol(input.id)
      : repo.getSymbolByName(input.name!, input.file);
    if (!symbol) {
      throw new Error(
        input.id
          ? `Symbol not found: ${input.id}`
          : `Symbol not found: ${input.name}${input.file ? ` in ${input.file}` : " (ambiguous or unknown)"}`,
      );
    }

    let staleRefreshed = false;
    const verifyFresh = (): boolean => {
      const real = realpathSync(join(canonicalRoot, symbol!.filePath));
      if (real !== canonicalRoot && !real.startsWith(`${canonicalRoot}${sep}`)) {
        throw new Error(`Refusing to read outside the project root: ${symbol!.filePath}`);
      }
      const st = statSync(real);
      const meta = repo.getFileMeta(symbol!.filePath);
      if (!meta || meta.mtimeMs !== Math.round(st.mtimeMs) || meta.sizeBytes !== st.size) {
        this.refreshSingleFile(projectId, repo, canonicalRoot, symbol!.filePath);
        return true;
      }
      return false;
    };

    const initialFilePath = symbol.filePath;
    try {
      if (verifyFresh()) {
        staleRefreshed = true;
        symbol = input.id ? repo.getSymbol(input.id) : repo.getSymbolByName(input.name!, input.file);
        if (!symbol) {
          throw new Error(
            "File changed since indexing and was refreshed; the symbol moved or was renamed — re-run symbol_search",
          );
        }
      }
      const real = realpathSync(join(canonicalRoot, symbol.filePath));
      const buffer = readFileSync(real);
      const meta = repo.getFileMeta(symbol.filePath);
      if (meta && createHash("sha256").update(buffer).digest("hex") !== meta.contentHash) {
        this.refreshSingleFile(projectId, repo, canonicalRoot, symbol.filePath);
        staleRefreshed = true;
        const again = input.id ? repo.getSymbol(input.id) : repo.getSymbolByName(input.name!, input.file);
        if (!again) {
          throw new Error("File changed since indexing and was refreshed; symbol moved or renamed — re-run symbol_search");
        }
        symbol = again;
      }
      const slice = buffer.subarray(symbol.byteStart, symbol.byteEnd).toString("utf8");
      const allLines = slice.split("\n");
      const maxLines = input.maxLines ?? 200;
      const lines = allLines.slice(0, maxLines);
      return {
        ok: true,
        projectId,
        id: symbol.id,
        file: symbol.filePath,
        name: symbol.name,
        kind: symbol.kind,
        qualifiedName: symbol.qualifiedName,
        source: symbol.source,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
        byteStart: symbol.byteStart,
        byteEnd: symbol.byteEnd,
        content: lines.join("\n"),
        lineCount: lines.length,
        totalLines: allLines.length,
        truncated: allLines.length > maxLines,
        ...(staleRefreshed ? { staleRefreshed: true as const } : {}),
        freshness: this.stateFor(projectId).status,
      };
    } catch (err) {
      if (err instanceof Error && /symbol_search|moved or renamed/.test(err.message)) throw err;
      throw new Error(
        `symbol_read failed for ${symbol?.filePath ?? initialFilePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async symbol_refs(
    projectId: string,
    rootPath: string,
    input: SymbolRefsInput,
  ): Promise<{
    ok: true;
    projectId: string;
    symbol: { id: string; name: string; kind: string; file: string };
    direction: "callers" | "callees" | "both";
    depth: number;
    callees: number;
    callers: number;
    lines: string[];
    approxTokens: number;
    truncated: boolean;
    estimated: true;
    freshness: CodeIndexState;
  }> {
    const freshness = await this.ensureIndexed(projectId, rootPath);
    const repo = this.getRepository(projectId);
    const start = this.resolveRefSymbol(repo, input.symbol, input.file);
    const direction = input.direction ?? "both";
    const depth = Math.max(1, Math.min(2, input.depth ?? 1));
    const tokenBudget = input.tokenBudget ?? 800;

    const callerLines: string[] = [];
    const calleeLines: string[] = [];
    const collect = (symbols: CodeSymbolRecord[], level: number): void => {
      const outIds = symbols.map((s) => s.id);
      if (direction === "callees" || direction === "both") {
        const edges = repo.edgesFrom(outIds);
        const seen = new Set<string>();
        for (const e of edges) {
          const key = `out:${e.fromId}:${e.kind}:${e.toName}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const target = e.toSymbolId ? repo.getSymbol(e.toSymbolId) : repo.getSymbolByName(e.toName);
          calleeLines.push(
            `${"  ".repeat(level - 1)}→ ${e.kind} ${e.toName}` +
              `${e.filePath ? ` (${e.filePath}:${e.line})` : ""} [${e.confidence}]` +
              `${target ? ` → ${target.filePath}:${target.startLine}` : ""}`,
          );
        }
        if (level < depth) {
          const next = edges
            .map((e) => (e.toSymbolId ? repo.getSymbol(e.toSymbolId) : repo.getSymbolByName(e.toName)))
            .filter((s): s is CodeSymbolRecord => s !== null && s.id !== start.id);
          const unique = new Map(next.map((s) => [s.id, s]));
          if (unique.size > 0) collect([...unique.values()], level + 1);
        }
      }
      if (direction === "callers" || direction === "both") {
        const names = [...new Set(symbols.flatMap((s) => [s.name, s.qualifiedName]))];
        const edges = repo.edgesTo(outIds, names);
        const seen = new Set<string>();
        for (const e of edges) {
          const key = `in:${e.toName ?? e.toSymbolId}:${e.kind}:${e.fromId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const from = repo.getSymbol(e.fromId);
          callerLines.push(
            `${"  ".repeat(level - 1)}← ${e.kind} ${from ? from.name : e.fromId}` +
              ` (${e.filePath}:${e.line}) [${e.confidence}]`,
          );
        }
      }
    };
    collect([start], 1);

    const allLines =
      direction === "callers"
        ? callerLines
        : direction === "callees"
          ? calleeLines
          : [...calleeLines, ...callerLines];
    const packed = packWithinTokenBudget(allLines, (l) => l, tokenBudget);
    return {
      ok: true,
      projectId,
      symbol: { id: start.id, name: start.name, kind: start.kind, file: start.filePath },
      direction,
      depth,
      callees: calleeLines.length,
      callers: callerLines.length,
      lines: packed.lines,
      approxTokens: packed.approxTokens,
      truncated: packed.truncated,
      estimated: true,
      freshness,
    };
  }

  private resolveRefSymbol(repo: CodeIndexBackend, symbol: string, file?: string): CodeSymbolRecord {
    const byId = /^[0-9a-f]{32}$/.test(symbol) ? repo.getSymbol(symbol) : null;
    if (byId) return byId;
    const byName = repo.getSymbolByName(symbol, file);
    if (byName) return byName;
    // Ambiguous name: return honest candidates for disambiguation.
    const hits = repo.searchSymbols({ query: symbol, limit: 10, trigramEnabled: this.trigramEnabled });
    const exact = hits.matches.filter((m) => m.name === symbol || m.qualifiedName === symbol).slice(0, 5);
    const detail = exact.map((m) => `${m.filePath}:${m.startLine}`).join(", ");
    throw new Error(`Symbol "${symbol}" is ambiguous or unknown${detail ? `; candidates: ${detail}` : ""}`);
  }

  async repo_map(
    projectId: string,
    rootPath: string,
    input: RepoMapInput,
  ): Promise<{
    ok: true;
    projectId: string;
    map: string;
    files: number;
    symbols: number;
    approxTokens: number;
    truncated: boolean;
    estimated: true;
    freshness: CodeIndexState;
  }> {
    const freshness = await this.ensureIndexed(projectId, rootPath);
    const repo = this.getRepository(projectId);
    const maxPerFile = input.maxSymbolsPerFile ?? 8;
    const tokenBudget = input.tokenBudget ?? 1200;
    const rows = repo.repoMapRows({ pathPrefix: input.pathPrefix, limit: 4000 });

    const byFile = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byFile.get(row.filePath);
      if (list) list.push(row);
      else byFile.set(row.filePath, [row]);
    }
    const fileEntries = [...byFile.entries()].map(([filePath, syms]) => {
      const top = syms.slice(0, maxPerFile);
      const score = top.reduce((acc, s) => acc + s.inDegree, 0);
      const exportedCount = top.filter((s) => s.exported).length;
      const docCount = top.filter((s) => s.docSummary !== null).length;
      return { filePath, top, score, exportedCount, docCount };
    });
    fileEntries.sort(
      (a, b) =>
        b.score - a.score ||
        b.exportedCount - a.exportedCount ||
        b.docCount - a.docCount ||
        a.filePath.localeCompare(b.filePath),
    );

    const lines: string[] = [];
    let lastFolder: string | null = null;
    for (const entry of fileEntries) {
      const folder = entry.filePath.includes("/") ? entry.filePath.slice(0, entry.filePath.lastIndexOf("/")) : "(root)";
      if (folder !== lastFolder) {
        lines.push(`${folder}/`);
        lastFolder = folder;
      }
      lines.push(`  ${entry.filePath.slice(entry.filePath.lastIndexOf("/") + 1)}:`);
      for (const s of entry.top) {
        lines.push(
          `    - ${s.name} (${s.kind}${s.exported ? ", exported" : ""})` +
            `${s.inDegree > 0 ? ` · ${s.inDegree} refs` : ""}` +
            `${s.docSummary ? ` — ${s.docSummary}` : ""}`,
        );
      }
    }
    const packed = packWithinTokenBudget(lines, (l) => l, tokenBudget);
    return {
      ok: true,
      projectId,
      map: packed.lines.join("\n"),
      files: fileEntries.length,
      symbols: fileEntries.reduce((acc, e) => acc + e.top.length, 0),
      approxTokens: packed.approxTokens,
      truncated: packed.truncated,
      estimated: true,
      freshness,
    };
  }

  async index_status(
    projectId: string,
    rootPath: string,
  ): Promise<{
    ok: true;
    backend: "sqlite-fts5";
    state: CodeIndexState;
    projectId: string;
    filesIndexed: number;
    filesStale: number;
    symbolsCount: number;
    edgesCount: number;
    languages: string[];
    dbBytes: number;
    lastIndexedAt: number | null;
    lastError: string | null;
    skippedCount: number;
  }> {
    const repo = this.getRepository(projectId);
    const stats = repo.getStats();
    // Honest staleness: cheap stat comparison of every indexed file.
    let filesStale = 0;
    let canonicalRoot: string | null = null;
    try {
      canonicalRoot = realpathSync(rootPath);
    } catch {
      canonicalRoot = null;
    }
    if (canonicalRoot) {
      for (const meta of repo.listFiles()) {
        try {
          const st = statSync(join(canonicalRoot, meta.path));
          if (Math.round(st.mtimeMs) !== meta.mtimeMs || st.size !== meta.sizeBytes) filesStale += 1;
        } catch {
          filesStale += 1; // file vanished
        }
      }
    }
    let state: CodeIndexState = this.stateFor(projectId).status;
    if (state === "current" && filesStale > 0) {
      state = "stale";
      // Pull-based, non-blocking refresh: kick a background incremental run.
      if (!this.runs.has(projectId)) void this.indexProject(projectId, rootPath);
    }
    let dbBytes = 0;
    const dbPath = this.resolveDbPath(projectId);
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        dbBytes += statSync(`${dbPath}${suffix}`).size;
      } catch {
        /* sidecar may not exist yet */
      }
    }
    return {
      ok: true,
      backend: "sqlite-fts5",
      state,
      projectId,
      filesIndexed: stats.filesIndexed,
      filesStale,
      symbolsCount: stats.symbolsCount,
      edgesCount: stats.edgesCount,
      languages: stats.languages,
      dbBytes,
      lastIndexedAt: stats.lastIndexedAt,
      lastError: stats.lastError,
      skippedCount: stats.skippedCount,
    };
  }

  // -------------------------------------------------------------- lifecycle

  /** Close every open per-project index DB (app shutdown). */
  async closeAll(): Promise<void> {
    this.closed = true;
    const closing = [...this.repos.values()];
    this.repos.clear();
    for (const repo of closing) {
      try {
        repo.close();
      } catch {
        /* already closed */
      }
    }
  }
}
