import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  discoverProjectFiles,
  isMinifiedSource,
  languageForPath,
  sniffBinary,
  vetFileContent,
} from "./scanner.js";

const dirs: string[] = [];
const gitDirs: string[] = [];

function tempRoot(prefix = "nc-code-scan-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  while (gitDirs.length > 0) rmSync(gitDirs.pop()!, { recursive: true, force: true });
});

describe("discoverProjectFiles", () => {
  it("discovers indexable languages and skips ignore rules, secrets, and non-code", () => {
    const root = tempRoot();
    writeFileSync(join(root, "app.ts"), "export {};\n");
    writeFileSync(join(root, "util.py"), "def f():\n    pass\n");
    writeFileSync(join(root, "main.go"), "package main\n");
    writeFileSync(join(root, "notes.md"), "# md\n");
    writeFileSync(join(root, "data.json"), "{}\n");
    writeFileSync(join(root, ".env"), "SECRET=1\n");
    writeFileSync(join(root, ".env.local"), "SECRET=1\n");
    writeFileSync(join(root, "server.pem"), "-----BEGIN-----\n");
    writeFileSync(join(root, "id_rsa"), "-----BEGIN-----\n");
    writeFileSync(join(root, "credentials.json"), "{}\n");
    writeFileSync(join(root, "secrets.enc"), "x\n");
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "dep.ts"), "export {};\n");

    const res = discoverProjectFiles(root);
    const paths = res.files.map((f) => f.relPath);
    expect(paths).toEqual(["app.ts", "main.go", "util.py"]);
    expect(res.files.map((f) => f.language)).toEqual(["typescript", "go", "python"]);
    expect(res.skipped.secret).toBeGreaterThanOrEqual(5);
    expect(res.skipped.ignored).toBeGreaterThanOrEqual(1); // node_modules
    expect(res.skipped.notIndexable).toBeGreaterThanOrEqual(2); // notes.md + data.json
  });

  it("respects .gitignore via git when inside a repo (spawnSync, no shell)", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-code-scan-git-"));
    gitDirs.push(root);
    writeFileSync(join(root, ".gitignore"), "generated/\n*.tmp.ts\n");
    writeFileSync(join(root, "keep.ts"), "export {};\n");
    mkdirSync(join(root, "generated"));
    writeFileSync(join(root, "generated", "gen.ts"), "export {};\n");
    writeFileSync(join(root, "skip.tmp.ts"), "export {};\n");
    const init = spawnSync("git", ["init", "-q"], { cwd: root });
    if (init.status !== 0) {
      // git unavailable in this environment: walker fallback still filters secrets
      return;
    }
    const res = discoverProjectFiles(root);
    expect(res.files.map((f) => f.relPath)).toEqual(["keep.ts"]);
  });

  it("falls back to the walker outside git repos and prunes skipped dirs", () => {
    const root = tempRoot();
    mkdirSync(join(root, "dist"));
    mkdirSync(join(root, "__pycache__"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "dist", "bundle.js"), "var a=1;\n");
    writeFileSync(join(root, "__pycache__", "m.pyc"), "x\n");
    writeFileSync(join(root, "src", "real.ts"), "export {};\n");
    const res = discoverProjectFiles(root);
    expect(res.files.map((f) => f.relPath)).toEqual(["src/real.ts"]);
  });

  it("rejects symlinks escaping the project root and accepts internal ones", () => {
    const root = tempRoot();
    const outside = tempRoot("nc-code-outside-");
    writeFileSync(join(outside, "outside.ts"), "export {};\n");
    writeFileSync(join(root, "real.ts"), "export {};\n");
    try {
      symlinkSync(join(outside, "outside.ts"), join(root, "escape.ts"));
      symlinkSync(join(root, "real.ts"), join(root, "internal.ts"));
    } catch {
      return; // filesystem without symlink support
    }
    const res = discoverProjectFiles(root);
    const paths = res.files.map((f) => f.relPath).sort();
    expect(paths).toContain("internal.ts");
    expect(paths).not.toContain("escape.ts");
    expect(res.skipped.symlinkEscape).toBe(1);
  });

  it("skips oversize files beyond the 512KB limit", () => {
    const root = tempRoot();
    const big = `export const pad = "${"x".repeat(600 * 1024)}";\n`;
    writeFileSync(join(root, "big.ts"), big);
    const res = discoverProjectFiles(root);
    expect(res.files).toHaveLength(0);
    expect(res.skipped.oversize).toBe(1);
  });
});

describe("languageForPath", () => {
  it("maps extensions to honest language tags", () => {
    expect(languageForPath("a.ts")).toBe("typescript");
    expect(languageForPath("a.tsx")).toBe("tsx");
    expect(languageForPath("a.mjs")).toBe("javascript");
    expect(languageForPath("a.jsx")).toBe("jsx");
    expect(languageForPath("a.py")).toBe("python");
    expect(languageForPath("a.hpp")).toBe("cpp");
    expect(languageForPath("a.cs")).toBe("csharp");
    expect(languageForPath("a.md")).toBeNull();
    expect(languageForPath("a.env")).toBeNull();
  });
});

describe("binary/minified detectors", () => {
  it("sniffs NUL bytes in the first 4KB", () => {
    expect(sniffBinary(Buffer.from("clean source code"))).toBe(false);
    const binary = Buffer.concat([Buffer.from("PK"), Buffer.from([0, 0, 1])]);
    expect(sniffBinary(binary)).toBe(true);
    const lateNull = Buffer.concat([Buffer.from("x".repeat(5000)), Buffer.from([0])]);
    expect(sniffBinary(lateNull)).toBe(false); // NUL beyond the probe window
  });

  it("flags minified content only on files > 4KB with avg line length > 500", () => {
    expect(isMinifiedSource("short", 10)).toBe(false);
    const smallMinified = `var a=${"x".repeat(300)};`;
    expect(isMinifiedSource(smallMinified, Buffer.byteLength(smallMinified))).toBe(false);
    const bigMinified = `var a=${"x".repeat(6000)};`;
    expect(isMinifiedSource(bigMinified, Buffer.byteLength(bigMinified))).toBe(true);
    const bigReadable = `${"let a = 1;\n".repeat(1000)}`;
    expect(isMinifiedSource(bigReadable, Buffer.byteLength(bigReadable))).toBe(false);
  });

  it("vetFileContent skips binary and minified files honestly", () => {
    const root = tempRoot();
    writeFileSync(join(root, "ok.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "bin.ts"), Buffer.from([0, 1, 2, 3]));
    const minified = `var a=${"x".repeat(6000)};`;
    writeFileSync(join(root, "min.ts"), minified);
    expect(vetFileContent(join(root, "ok.ts"), 22)).toHaveProperty("content");
    expect(vetFileContent(join(root, "bin.ts"), 4)).toEqual({ skip: "binary" });
    expect(vetFileContent(join(root, "min.ts"), Buffer.byteLength(minified))).toEqual({ skip: "minified" });
    expect(vetFileContent(join(root, "missing.ts"), 10)).toEqual({ skip: "unreadable" });
  });
});
