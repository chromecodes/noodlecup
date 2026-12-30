import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import {
  CODE_INDEX_META_SCHEMA_VERSION_KEY,
  buildFtsMatchQuery,
  buildTrigramMatchQuery,
  likeEscapePrefix,
  openCodeIndexDb,
} from "./code-index.js";
import {
  makeSymbolId,
  splitIdentifierTokens,
  type CodeIndexFileUpsert,
  type CodeIndexParsedEdge,
  type CodeIndexParsedSymbol,
} from "@noodlecup/domain";

const dirs: string[] = [];

function tempFileDb(): { dbPath: string; repo: ReturnType<typeof openCodeIndexDb> } {
  const dir = mkdtempSync(join(tmpdir(), "nc-code-index-"));
  dirs.push(dir);
  const dbPath = join(dir, "indexes", "proj-1.db");
  return { dbPath, repo: openCodeIndexDb(dbPath) };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function sym(over: Partial<CodeIndexParsedSymbol> & { name: string; filePath: string }): CodeIndexParsedSymbol {
  const kind = over.kind ?? "function";
  const startLine = over.startLine ?? 1;
  return {
    id: over.id ?? makeSymbolId(over.filePath, kind, over.qualifiedName ?? over.name, startLine),
    name: over.name,
    qualifiedName: over.qualifiedName ?? over.name,
    kind,
    exported: over.exported ?? false,
    startLine,
    endLine: over.endLine ?? startLine + 2,
    byteStart: over.byteStart ?? 0,
    byteEnd: over.byteEnd ?? 30,
    signature: over.signature ?? `function ${over.name}()`,
    docSummary: over.docSummary ?? null,
    parentId: over.parentId ?? null,
    source: over.source ?? "ts-ast",
  };
}

function edge(over: Partial<CodeIndexParsedEdge> & { fromId: string; toName: string }): CodeIndexParsedEdge {
  return {
    fromId: over.fromId,
    toName: over.toName,
    toSymbolId: over.toSymbolId ?? null,
    kind: over.kind ?? "calls",
    confidence: over.confidence ?? "ast",
    line: over.line ?? 1,
  };
}

function fileUpsert(over: {
  path: string;
  symbols: CodeIndexParsedSymbol[];
  edges?: CodeIndexParsedEdge[];
  language?: string;
  content?: string;
}): CodeIndexFileUpsert {
  const content = over.content ?? `// ${over.path}`;
  return {
    path: over.path,
    language: over.language ?? "typescript",
    sizeBytes: Buffer.byteLength(content),
    mtimeMs: 1_000,
    contentHash: createHash("sha256").update(content).digest("hex"),
    parseError: null,
    symbols: over.symbols,
    edges: over.edges ?? [],
  };
}

describe("openCodeIndexDb", () => {
  it("creates the WAL database with FTS5 tables and records the schema version", () => {
    const { dbPath, repo } = tempFileDb();
    try {
      expect(statSync(dbPath).isFile()).toBe(true);
      expect(repo.getMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY)).toBe("1");
      const journal = repo.db.prepare(`PRAGMA journal_mode`).get() as { journal_mode: string };
      expect(journal.journal_mode.toLowerCase()).toBe("wal");
      const tables = (
        repo.db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table','view')`).all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(tables).toContain("code_files");
      expect(tables).toContain("code_symbols");
      expect(tables).toContain("code_edges");
      expect(tables).toContain("code_symbols_fts");
      expect(tables).toContain("code_symbols_trigram");
    } finally {
      repo.close();
    }
  });
});

describe("upsert / cascade / staleness", () => {
  it("upserts files with symbols+edges, syncs FTS, and cascades delete", () => {
    const { repo } = tempFileDb();
    try {
      const a = sym({ name: "getUserById", filePath: "src/users.ts", exported: true, docSummary: "Load a user." });
      const b = sym({ name: "handler", filePath: "src/users.ts" });
      repo.upsertFiles([
        fileUpsert({
          path: "src/users.ts",
          symbols: [a, b],
          edges: [edge({ fromId: b.id, toName: "getUserById" })],
        }),
      ]);
      let stats = repo.getStats();
      expect(stats.filesIndexed).toBe(1);
      expect(stats.symbolsCount).toBe(2);
      expect(stats.edgesCount).toBe(1);
      expect(stats.languages).toEqual(["typescript"]);

      // FTS finds by token prefix.
      const ftsHit = repo.searchSymbols({ query: "getUser", limit: 10, trigramEnabled: true });
      expect(ftsHit.matches.map((m) => m.name)).toContain("getUserById");

      // Exact match wins with the highest rank.
      const exact = repo.searchSymbols({ query: "getUserById", limit: 10, trigramEnabled: true });
      expect(exact.matches[0]?.name).toBe("getUserById");
      expect(exact.matches[0]?.docSummary).toBe("Load a user.");

      // Trigram substring fallback catches fragments word tokenization misses.
      const tri = repo.searchSymbols({ query: "By", limit: 10, trigramEnabled: true });
      expect(tri.matches.map((m) => m.name)).toContain("getUserById");

      // Edge target resolved to the same-file symbol.
      const outs = repo.edgesFrom([b.id]);
      expect(outs).toHaveLength(1);
      expect(outs[0]!.toSymbolId).toBe(a.id);
      const ins = repo.edgesTo([a.id]);
      expect(ins).toHaveLength(1);
      expect(ins[0]!.fromId).toBe(b.id);

      // Re-upsert replaces atomically (no duplicates).
      repo.upsertFiles([fileUpsert({ path: "src/users.ts", symbols: [a, b] })]);
      stats = repo.getStats();
      expect(stats.symbolsCount).toBe(2);
      expect(stats.edgesCount).toBe(0);

      // Delete cascades everywhere, including FTS.
      repo.deleteFiles(["src/users.ts"]);
      stats = repo.getStats();
      expect(stats.filesIndexed).toBe(0);
      expect(stats.symbolsCount).toBe(0);
      expect(stats.edgesCount).toBe(0);
      expect(repo.searchSymbols({ query: "getUserById", limit: 10, trigramEnabled: true }).matches).toHaveLength(0);
    } finally {
      repo.close();
    }
  });

  it("removes dangling to_symbol_id refs when the target file is re-indexed or deleted", () => {
    const { repo } = tempFileDb();
    try {
      const target = sym({ name: "sharedHelper", filePath: "src/shared.ts" });
      const caller = sym({ name: "caller", filePath: "src/other.ts" });
      repo.upsertFiles([
        fileUpsert({ path: "src/shared.ts", symbols: [target] }),
        fileUpsert({ path: "src/other.ts", symbols: [caller] }),
      ]);
      // Cross-file edge resolved by unique name.
      repo.upsertFiles([
        fileUpsert({ path: "src/other.ts", symbols: [caller], edges: [edge({ fromId: caller.id, toName: "sharedHelper" })] }),
      ]);
      expect(repo.edgesFrom([caller.id])[0]!.toSymbolId).toBe(target.id);

      // Deleting the target file must not leave a dangling pointer.
      repo.deleteFiles(["src/shared.ts"]);
      expect(repo.edgesFrom([caller.id])[0]!.toSymbolId).toBeNull();
    } finally {
      repo.close();
    }
  });

  it("touches files without reparsing (mtime/size update keeps hash)", () => {
    const { repo } = tempFileDb();
    try {
      const s = sym({ name: "f", filePath: "a.ts" });
      repo.upsertFiles([fileUpsert({ path: "a.ts", symbols: [s] })]);
      repo.touchFile("a.ts", 2_000, 999);
      const meta = repo.listFiles();
      expect(meta).toHaveLength(1);
      expect(meta[0]!.mtimeMs).toBe(2_000);
      expect(meta[0]!.sizeBytes).toBe(999);
      expect(repo.getStats().symbolsCount).toBe(1);
    } finally {
      repo.close();
    }
  });
});

describe("search ranking, filters, and honesty", () => {
  it("applies kind, language, pathPrefix, and exportedOnly filters", () => {
    const { repo } = tempFileDb();
    try {
      const f = sym({ name: "buildApp", filePath: "apps/server/src/app.ts", exported: true, kind: "function" });
      const c = sym({ name: "BuildConfig", filePath: "apps/console/src/config.ts", kind: "interface", exported: true });
      const py = sym({ name: "build_app", filePath: "scripts/build.py", kind: "function", source: "regex-heuristic" });
      repo.upsertFiles([
        fileUpsert({ path: "apps/server/src/app.ts", symbols: [f] }),
        fileUpsert({ path: "apps/console/src/config.ts", symbols: [c], language: "tsx" }),
        fileUpsert({ path: "scripts/build.py", symbols: [py], language: "python" }),
      ]);
      const byKind = repo.searchSymbols({ query: "build", kind: "interface", limit: 10, trigramEnabled: true });
      expect(byKind.matches.map((m) => m.name)).toEqual(["BuildConfig"]);
      const byLang = repo.searchSymbols({ query: "build", language: "python", limit: 10, trigramEnabled: true });
      expect(byLang.matches.map((m) => m.name)).toEqual(["build_app"]);
      const byPrefix = repo.searchSymbols({ query: "build", pathPrefix: "apps/server", limit: 10, trigramEnabled: true });
      expect(byPrefix.matches.map((m) => m.name)).toEqual(["buildApp"]);
      const exported = repo.searchSymbols({ query: "build", exportedOnly: true, limit: 10, trigramEnabled: true });
      expect(exported.matches.every((m) => m.exported)).toBe(true);
      expect(exported.totalMatches).toBeGreaterThan(0);
    } finally {
      repo.close();
    }
  });

  it("respects limit and reports totalMatches/truncated honestly", () => {
    const { repo } = tempFileDb();
    try {
      const symbols = Array.from({ length: 6 }, (_, i) =>
        sym({ name: `widgetPart${i}`, filePath: `src/w${i}.ts`, exported: true }),
      );
      repo.upsertFiles(symbols.map((s, i) => fileUpsert({ path: `src/w${i}.ts`, symbols: [s] })));
      const res = repo.searchSymbols({ query: "widget", limit: 2, trigramEnabled: true });
      expect(res.matches).toHaveLength(2);
      expect(res.totalMatches).toBe(6);
      expect(res.truncated).toBe(true);
      const full = repo.searchSymbols({ query: "widget", limit: 10, trigramEnabled: true });
      expect(full.matches).toHaveLength(6);
      expect(full.truncated).toBe(false);
    } finally {
      repo.close();
    }
  });

  it("returns null for ambiguous names (honest, caller disambiguates)", () => {
    const { repo } = tempFileDb();
    try {
      repo.upsertFiles([
        fileUpsert({ path: "a.ts", symbols: [sym({ name: "render", filePath: "a.ts" })] }),
        fileUpsert({ path: "b.ts", symbols: [sym({ name: "render", filePath: "b.ts" })] }),
      ]);
      expect(repo.getSymbolByName("render")).toBeNull();
      expect(repo.getSymbolByName("render", "a.ts")?.filePath).toBe("a.ts");
    } finally {
      repo.close();
    }
  });
});

describe("repo_map ranked rows", () => {
  it("ranks symbols by real in-degree with per-row provenance", () => {
    const { repo } = tempFileDb();
    try {
      const hub = sym({ name: "core", filePath: "src/core.ts", exported: true, docSummary: "Core helper." });
      const leaf = sym({ name: "leaf", filePath: "src/leaf.ts" });
      const c1 = sym({ name: "c1", filePath: "src/c1.ts" });
      const c2 = sym({ name: "c2", filePath: "src/c2.ts" });
      repo.upsertFiles([
        fileUpsert({ path: "src/core.ts", symbols: [hub] }),
        fileUpsert({ path: "src/leaf.ts", symbols: [leaf] }),
        fileUpsert({ path: "src/c1.ts", symbols: [c1], edges: [edge({ fromId: c1.id, toName: "core" })] }),
        fileUpsert({ path: "src/c2.ts", symbols: [c2], edges: [edge({ fromId: c2.id, toName: "core" })] }),
      ]);
      const rows = repo.repoMapRows({ limit: 10 });
      expect(rows[0]!.name).toBe("core");
      expect(rows[0]!.inDegree).toBe(2);
      expect(rows[0]!.filePath).toBe("src/core.ts");
      const scoped = repo.repoMapRows({ pathPrefix: "src/leaf", limit: 10 });
      expect(scoped.map((r) => r.name)).toEqual(["leaf"]);
    } finally {
      repo.close();
    }
  });
});

describe("schema version wipe", () => {
  it("wipes and rebuilds when the stored schema version is incompatible", () => {
    const { repo } = tempFileDb();
    try {
      repo.upsertFiles([fileUpsert({ path: "a.ts", symbols: [sym({ name: "f", filePath: "a.ts" })] })]);
      expect(repo.getStats().symbolsCount).toBe(1);
      // Simulate an incompatible future schema.
      repo.setMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY, "999");
      repo.close();

      const reopened = openCodeIndexDb(join(dirs[dirs.length - 1]!, "indexes", "proj-1.db"));
      try {
        const stats = reopened.getStats();
        expect(stats.filesIndexed).toBe(0);
        expect(stats.symbolsCount).toBe(0);
        expect(reopened.getMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY)).toBe("1");
      } finally {
        reopened.close();
      }
    } finally {
      // repo already closed above
    }
  });
});

describe("fts/trigram query builders", () => {
  it("builds safe quoted prefix OR queries", () => {
    expect(buildFtsMatchQuery("getUserById")).toBe(`"get"* OR "user"* OR "by"* OR "id"*`);
    expect(buildFtsMatchQuery("")).toBe("");
    expect(buildFtsMatchQuery('ev"il')).not.toContain('""');
  });

  it("quotes trigram queries and requires 3+ chars", () => {
    expect(buildTrigramMatchQuery("By")).toBeNull();
    expect(buildTrigramMatchQuery("Byte")).toBe(`"Byte"`);
    expect(likeEscapePrefix("src/app_1%")).toBe("src/app\\_1\\%");
  });
});
