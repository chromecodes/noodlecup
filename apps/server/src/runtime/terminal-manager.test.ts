import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendCapped,
  resolveShell,
  TerminalManager,
  TERMINAL_SCROLLBACK_BYTES,
} from "./terminal-manager.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, ms = 10000): Promise<void> {
  const start = Date.now();
  while (!fn()) { if (Date.now() - start > ms) throw new Error("waitFor timeout"); await sleep(20); }
}

const managers: TerminalManager[] = [];
afterEach(() => {
  while (managers.length > 0) managers.pop()!.closeAll();
});

function makeManager(): TerminalManager {
  const m = new TerminalManager();
  managers.push(m);
  return m;
}

describe("resolveShell", () => {
  it("prefers an existing explicit shell, then $SHELL, then a system fallback", () => {
    expect(resolveShell("/bin/sh")).toBe("/bin/sh");
    expect(resolveShell("/nonexistent/shell-xyz")).toMatch(/^(\/bin\/sh|powershell)$/);
    const fallback = resolveShell(null);
    expect(fallback.length).toBeGreaterThan(0);
    expect(existsSync(fallback) || process.platform === "win32").toBe(true);
  });
});

describe("appendCapped", () => {
  it("keeps short buffers verbatim", () => {
    expect(appendCapped("abc", "def", 100)).toBe("abcdef");
  });

  it("keeps only the trailing bytes up to the cap", () => {
    const out = appendCapped("x".repeat(1000), "y".repeat(1000), 500);
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(500);
    expect(out.endsWith("y")).toBe(true);
    expect(out.startsWith("x")).toBe(false);
  });

  it("never splits a multibyte character", () => {
    const chunk = "é".repeat(600); // 2 bytes each → 1200 bytes
    const out = appendCapped("", chunk, 500);
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(500);
    expect(out).not.toContain("\uFFFD");
    expect([...out].every((ch) => ch === "é")).toBe(true);
  });
});

describe("TerminalManager", () => {
  it("spawns a shell, streams output, and accepts input", async () => {
    const m = makeManager();
    const dir = mkdtempSync(join(tmpdir(), "nc-term-"));
    const outputs: Array<{ termId: string; data: string; stream: string }> = [];
    const exits: Array<{ termId: string; code: number | null }> = [];
    m.onOutput((termId, data, stream) => outputs.push({ termId, data, stream }));
    m.onExit((termId, code) => exits.push({ termId, code }));

    expect(m.open("t1", dir)).toBe(true);
    expect(m.open("t1", dir)).toBe(false); // duplicate id is refused
    expect(m.has("t1")).toBe(true);

    m.write("t1", "echo nc-term-ok\n");
    await waitFor(() => outputs.some((o) => o.data.includes("nc-term-ok")));
    expect(m.scrollback("t1")).toContain("nc-term-ok");

    m.kill("t1");
    await waitFor(() => exits.some((e) => e.termId === "t1"));
    expect(m.has("t1")).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("captures stderr output", async () => {
    const m = makeManager();
    const outputs: Array<{ data: string; stream: string }> = [];
    m.onOutput((_id, data, stream) => outputs.push({ data, stream }));
    m.open("t-err", tmpdir());
    m.write("t-err", "echo nc-term-err >&2\n");
    await waitFor(() => outputs.some((o) => o.stream === "stderr" && o.data.includes("nc-term-err")));
  });

  it("reports exit for unknown writes and no-ops for missing sessions", async () => {
    const m = makeManager();
    expect(m.write("ghost", "x")).toBe(false);
    expect(() => m.kill("ghost")).not.toThrow();
    expect(m.scrollback("ghost")).toBe("");

    const exits: Array<{ termId: string; code: number | null }> = [];
    m.onExit((termId, code) => exits.push({ termId, code }));
    m.open("t-exit", tmpdir());
    // `exit 0` terminates the shell and surfaces the exit code.
    m.write("t-exit", "exit 0\n");
    await waitFor(() => exits.some((e) => e.termId === "t-exit"));
    expect(exits.find((e) => e.termId === "t-exit")!.code).toBe(0);
    expect(m.write("t-exit", "x")).toBe(false);
  });

  it("closeAll kills every live session", async () => {
    const m = new TerminalManager();
    const exits: string[] = [];
    m.onExit((termId) => exits.push(termId));
    m.open("a", tmpdir());
    m.open("b", tmpdir());
    m.closeAll();
    await waitFor(() => exits.includes("a") && exits.includes("b"));
    expect(m.has("a")).toBe(false);
    expect(m.has("b")).toBe(false);
  });

  it("caps scrollback at the 128 KB ring buffer", async () => {
    const m = makeManager();
    m.open("t-cap", tmpdir());
    // ~200 KB of output through one write.
    m.write("t-cap", `echo ${"z".repeat(200_000)}\n`);
    await waitFor(() => m.scrollback("t-cap").length >= TERMINAL_SCROLLBACK_BYTES);
    await sleep(300);
    expect(Buffer.byteLength(m.scrollback("t-cap"), "utf8")).toBeLessThanOrEqual(TERMINAL_SCROLLBACK_BYTES);
  });
});