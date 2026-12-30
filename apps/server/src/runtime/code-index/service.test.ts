import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodeIndexService } from "./service.js";

const dirs: string[] = [];

function tempDir(prefix = "nc-code-svc-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(home: string): CodeIndexService {
  return new CodeIndexService({ noodlecupHome: home, syncDeadlineMs: 500 });
}

function writeProject(root: string): void {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src", "math.ts"),
    `/** Adds two numbers. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n`,
  );
  writeFileSync(
    join(root, "src", "calc.ts"),
    `import { add } from "./math.js";\n\nexport function calculate(): number {\n  return add(1, 2);\n}\n`,
  );
  writeFileSync(join(root, ".env"), "TOKEN=supersecret\n");
  writeFileSync(join(root, "README.md"), "# docs\n");
}

describe("CodeIndexService", () => {
  it("indexes a small project on first ensureIndexed and reports honest state", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      const state = await svc.ensureIndexed("proj-1", root);
      expect(state).toBe("current");
      const status = await svc.index_status("proj-1", root);
      expect(status.ok).toBe(true);
      expect(status.backend).toBe("sqlite-fts5");
      expect(status.state).toBe("current");
      expect(status.filesIndexed).toBe(2); // README.md + .env are excluded
      expect(status.languages.sort()).toEqual(["typescript"]);
      expect(status.symbolsCount).toBe(2);
      expect(status.edgesCount).toBe(2); // calculate → add (imports + calls AST edges)
      expect(status.dbBytes).toBeGreaterThan(0);
      expect(status.lastError).toBeNull();
      expect(svc.resolveDbPath("proj-1")).toBe(join(home, "indexes", "proj-1.db"));
    } finally {
      await svc.closeAll();
    }
  });

  it("searches symbols with honest token accounting", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const res = await svc.symbol_search("p", root, { query: "add" });
      expect(res.ok).toBe(true);
      expect(res.estimated).toBe(true);
      expect(res.results.length).toBeGreaterThan(0);
      const add = res.results.find((r) => r.name === "add")!;
      expect(add.kind).toBe("function");
      expect(add.file).toBe("src/math.ts");
      expect(add.source).toBe("ts-ast");
      expect(add.line).toContain("add | function | src/math.ts:2-4 | ts-ast");
      expect(add.line).toContain("Adds two numbers.");
      expect(res.approxTokens).toBeGreaterThan(0);
      expect(res.freshness).toBe("current");

      const scoped = await svc.symbol_search("p", root, { query: "add", pathPrefix: "src/calc" });
      expect(scoped.results).toHaveLength(0); // add is defined in math.ts only
    } finally {
      await svc.closeAll();
    }
  });

  it("reads symbols by byte slice with honest staleness refresh", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const found = await svc.symbol_search("p", root, { query: "calculate" });
      const calc = found.results.find((r) => r.name === "calculate")!;
      const read = await svc.symbol_read("p", root, { id: calc.id });
      expect(read.ok).toBe(true);
      expect(read.file).toBe("src/calc.ts");
      expect(read.content).toContain("export function calculate(): number {");
      expect(read.content).toContain("add(1, 2)");
      expect(read.source).toBe("ts-ast");
      expect(read.staleRefreshed).toBeUndefined();

      // Mutate the file body in place → symbol_read refreshes honestly and returns updated content.
      writeFileSync(
        join(root, "src", "calc.ts"),
        `import { add } from "./math.js";\n\nexport function calculate(): number {\n  return add(2, 3);\n}\n`,
      );
      const future = new Date(Date.now() + 5000);
      utimesSync(join(root, "src", "calc.ts"), future, future);
      const refreshed = await svc.symbol_read("p", root, { id: calc.id });
      expect(refreshed.ok).toBe(true);
      expect(refreshed.staleRefreshed).toBe(true);
      expect(refreshed.content).toContain("add(2, 3)");

      // Rename the symbol → old id is honestly reported as moved/renamed (never silently swapped).
      writeFileSync(
        join(root, "src", "calc.ts"),
        `import { add } from "./math.js";\n\nexport function calculateV2(): number {\n  return add(2, 3);\n}\n`,
      );
      const later = new Date(Date.now() + 10_000);
      utimesSync(join(root, "src", "calc.ts"), later, later);
      await expect(svc.symbol_read("p", root, { id: calc.id })).rejects.toThrow(/moved or was renamed/);

      // Reads by file+name also work after refresh.
      const byName = await svc.symbol_read("p", root, { file: "src/math.ts", name: "add" });
      expect(byName.name).toBe("add");
      expect(byName.content).toContain("return a + b;");
    } finally {
      await svc.closeAll();
    }
  });

  it("walks call edges both directions with per-edge confidence", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const both = await svc.symbol_refs("p", root, { symbol: "add" });
      expect(both.ok).toBe(true);
      expect(both.estimated).toBe(true);
      expect(both.callers).toBeGreaterThanOrEqual(1);
      expect(both.lines.join("\n")).toContain("calculate");
      expect(both.lines.join("\n")).toContain("[ast]");

      const callees = await svc.symbol_refs("p", root, { symbol: "calculate", direction: "callees" });
      expect(callees.lines.join("\n")).toContain("→ calls add");
      expect(callees.callers).toBe(0);

      const depth2 = await svc.symbol_refs("p", root, { symbol: "add", direction: "callers", depth: 2 });
      expect(depth2.depth).toBe(2);
    } finally {
      await svc.closeAll();
    }
  });

  it("builds an in-degree-ranked repo map within the token budget", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const map = await svc.repo_map("p", root, {});
      expect(map.ok).toBe(true);
      expect(map.estimated).toBe(true);
      expect(map.files).toBe(2);
      expect(map.map).toContain("src/");
      expect(map.map).toContain("math.ts:");
      expect(map.map).toContain("- add (function, exported) · ");
      expect(map.map).toContain("Adds two numbers.");
      expect(map.approxTokens).toBeLessThanOrEqual(1200);

      // Add enough documented symbols so tokenBudget: 100 genuinely truncates.
      writeFileSync(
        join(root, "src", "helpers.ts"),
        [
          "/** Format a verbose diagnostic message for operator review and troubleshooting logs. */",
          "export function formatDiagnosticAlpha(value: string): string { return value; }",
          "/** Format a second verbose diagnostic message for operator review and troubleshooting logs. */",
          "export function formatDiagnosticBeta(value: string): string { return value; }",
          "/** Format a third verbose diagnostic message for operator review and troubleshooting logs. */",
          "export function formatDiagnosticGamma(value: string): string { return value; }",
        ].join("\n"),
      );
      await svc.indexProject("p", root);
      const full = await svc.repo_map("p", root, {});
      expect(full.symbols).toBe(5);
      const capped = await svc.repo_map("p", root, { tokenBudget: 100, maxSymbolsPerFile: 3 });
      expect(capped.truncated).toBe(true);
      expect(capped.approxTokens).toBeLessThanOrEqual(100);
      const perFile = await svc.repo_map("p", root, { maxSymbolsPerFile: 1 });
      expect(perFile.symbols).toBe(3);
      expect(perFile.symbols).toBeLessThan(full.symbols);
    } finally {
      await svc.closeAll();
    }
  });

  it("re-indexes incrementally: unchanged files skipped, edits parsed, deletes cascade", async () => {
    const root = tempDir();
    const home = tempDir();
    writeProject(root);
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const first = await svc.indexProject("p", root);
      expect(first.state).toBe("current");
      expect(first.stats.filesParsed).toBe(0); // all unchanged on immediate re-run
      expect(first.stats.filesUnchanged).toBe(2);

      // Modify one file.
      writeFileSync(join(root, "src", "math.ts"), "export function add(a: number, b: number): number {\n  return a + b;\n}\nexport function sub(a: number, b: number): number {\n  return a - b;\n}\n");
      const second = await svc.indexProject("p", root);
      expect(second.stats.filesParsed).toBe(1);
      expect(second.stats.filesUnchanged).toBe(1);
      const search = await svc.symbol_search("p", root, { query: "sub" });
      expect(search.results.some((r) => r.name === "sub")).toBe(true);

      // Delete a file → cascades out of every table.
      rmSync(join(root, "src", "calc.ts"));
      const third = await svc.indexProject("p", root);
      expect(third.stats.filesDeleted).toBe(1);
      const status = await svc.index_status("p", root);
      expect(status.filesIndexed).toBe(1);
      const gone = await svc.symbol_search("p", root, { query: "calculate" });
      expect(gone.results).toHaveLength(0);
      expect(gone.totalMatches).toBe(0);
    } finally {
      await svc.closeAll();
    }
  });

  it("per-project databases are isolated and closeAll shuts down cleanly", async () => {
    const rootA = tempDir();
    const rootB = tempDir();
    const home = tempDir();
    writeProject(rootA);
    writeFileSync(join(rootB, "only.py"), "def only():\n    pass\n");
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("a", rootA);
      await svc.ensureIndexed("b", rootB);
      const aStatus = await svc.index_status("a", rootA);
      const bStatus = await svc.index_status("b", rootB);
      expect(aStatus.filesIndexed).toBe(2);
      expect(bStatus.languages).toEqual(["python"]);
      expect(svc.hasIndex("a")).toBe(true);
      expect(svc.resolveDbPath("a")).not.toBe(svc.resolveDbPath("b"));
    } finally {
      await svc.closeAll();
      expect(svc.hasIndex("a")).toBe(false);
      await expect(svc.symbol_search("a", rootA, { query: "add" })).rejects.toThrow(/closed/i);
    }
  });

  it("reports error state honestly for an unreadable project root", async () => {
    const home = tempDir();
    const svc = makeService(home);
    try {
      const state = await svc.ensureIndexed("p", join(tempDir(), "does-not-exist"));
      expect(state).toBe("error");
      const status = await svc.index_status("p", join(home, "missing-root"));
      // Root unreadable: containment stat loop is skipped, state honest.
      expect(status.state).toBe("error");
    } finally {
      await svc.closeAll();
    }
  });

  it("indexes polyglot sources with honest regex-heuristic provenance", async () => {
    const root = tempDir();
    const home = tempDir();
    writeFileSync(join(root, "svc.py"), "def api_handler():\n    \"\"\"Handle API.\"\"\"\n    pass\n");
    const svc = makeService(home);
    try {
      await svc.ensureIndexed("p", root);
      const res = await svc.symbol_search("p", root, { query: "api_handler" });
      expect(res.results).toHaveLength(1);
      expect(res.results[0]!.source).toBe("regex-heuristic");
      const read = await svc.symbol_read("p", root, { name: "api_handler" });
      expect(read.content).toContain("def api_handler():");
      expect(read.totalLines).toBeGreaterThanOrEqual(1);
    } finally {
      await svc.closeAll();
    }
  });
});
