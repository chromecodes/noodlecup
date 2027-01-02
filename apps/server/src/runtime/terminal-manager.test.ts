import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendCapped,
  preferUnpackedAsarPath,
  resolvePtyBridgePath,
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

describe("resolvePtyBridgePath", () => {
  it("resolves the Python PTY bridge next to the runtime module", () => {
    const path = resolvePtyBridgePath();
    expect(path.endsWith("pty-bridge.py")).toBe(true);
    expect(existsSync(path)).toBe(true);
  });

  it("prefers the unpacked asar copy when packaged with electron-builder", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-asar-"));
    try {
      const unpackedDir = join(root, "app.asar.unpacked", "dist");
      mkdirSync(unpackedDir, { recursive: true });
      const unpacked = join(unpackedDir, "pty-bridge.py");
      writeFileSync(unpacked, "# bridge");
      const asarPath = join(root, "app.asar", "dist", "pty-bridge.py");
      expect(preferUnpackedAsarPath(asarPath)).toBe(unpacked);
      // Unrelated paths are untouched.
      expect(preferUnpackedAsarPath("/tmp/pty-bridge.py")).toBe("/tmp/pty-bridge.py");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
  it("opens a real interactive PTY with a prompt, streams output, and accepts input", async () => {
    const m = makeManager();
    const dir = mkdtempSync(join(tmpdir(), "nc-term-"));
    const outputs: string[] = [];
    m.onOutput((_id, data) => outputs.push(data));

    expect(m.open("t1", dir, { shell: "/bin/sh" })).toBe(true);
    expect(m.open("t1", dir)).toBe(false); // duplicate id is refused
    expect(m.has("t1")).toBe(true);

    // Interactive shell prints a prompt on the PTY before any input.
    await waitFor(() => outputs.join("").length > 0);

    expect(m.write("t1", "printf 'nc-%s\\n' term-ok\n")).toBe(true);
    await waitFor(() => outputs.join("").includes("nc-term-ok"));
    expect(m.scrollback("t1")).toContain("nc-term-ok");

    m.kill("t1");
    await waitFor(() => !m.has("t1"));
    rmSync(dir, { recursive: true, force: true });
  });

  it("preserves ANSI escape codes in PTY output", async () => {
    const m = makeManager();
    const outputs: string[] = [];
    m.onOutput((_id, data) => outputs.push(data));
    m.open("t-ansi", tmpdir(), { shell: "/bin/sh" });
    m.write("t-ansi", "printf '\\033[32mGREEN\\033[0m\\n'\n");
    await waitFor(() => outputs.join("").includes("\x1b[32mGREEN\x1b[0m"));
  });

  it("merges shell stderr into the PTY output stream", async () => {
    const m = makeManager();
    const outputs: Array<{ data: string; stream: string }> = [];
    m.onOutput((_id, data, stream) => outputs.push({ data, stream }));
    m.open("t-err", tmpdir(), { shell: "/bin/sh" });
    m.write("t-err", "printf 'nc-err-msg\\n' >&2\n");
    await waitFor(() => outputs.some((o) => o.data.includes("nc-err-msg")));
    expect(outputs.every((o) => o.stream === "stdout")).toBe(true);
  });

  it("resize updates the PTY window size for stty", async () => {
    const m = makeManager();
    const outputs: string[] = [];
    m.onOutput((_id, data) => outputs.push(data));
    expect(m.open("t-resize", tmpdir(), { shell: "/bin/sh", cols: 80, rows: 24 })).toBe(true);
    await waitFor(() => outputs.join("").length > 0);

    m.write("t-resize", "echo SIZE=$(stty size)\n");
    await waitFor(() => outputs.join("").includes("SIZE=24 80"));

    expect(m.resize("t-resize", 100, 30)).toBe(true);
    m.write("t-resize", "echo SIZE=$(stty size)\n");
    await waitFor(() => outputs.join("").includes("SIZE=30 100"));

    // Out-of-bounds or missing sessions are refused.
    expect(m.resize("t-resize", 1, 30)).toBe(false);
    expect(m.resize("t-resize", 501, 30)).toBe(false);
    expect(m.resize("t-resize", 100, 0)).toBe(false);
    expect(m.resize("t-resize", 100, 201)).toBe(false);
    expect(m.resize("ghost", 80, 24)).toBe(false);
    expect(m.resize("t-resize", 100.5, 30)).toBe(false);
  });

  it("delivers Ctrl+C to the foreground process and keeps the shell alive", async () => {
    const m = makeManager();
    const outputs: string[] = [];
    m.onOutput((_id, data) => outputs.push(data));
    m.open("t-int", tmpdir(), { shell: "/bin/sh" });
    await waitFor(() => outputs.join("").length > 0);

    m.write("t-int", "printf 'NC_%s\\n' ready; sleep 30; printf 'NC_%s\\n' done\n");
    await waitFor(() => outputs.join("").includes("NC_ready"));
    await sleep(100); // let the foreground sleep start after the marker
    m.write("t-int", "\x03");
    await sleep(150);
    m.write("t-int", "printf 'NC_%s\\n' alive\n");
    await waitFor(() => outputs.join("").includes("NC_alive"));
    expect(outputs.join("")).not.toContain("NC_done");
  });

  it("reports exit for unknown writes and no-ops for missing sessions", async () => {
    const m = makeManager();
    expect(m.write("ghost", "x")).toBe(false);
    expect(() => m.kill("ghost")).not.toThrow();
    expect(m.scrollback("ghost")).toBe("");

    const exits: Array<{ termId: string; code: number | null }> = [];
    m.onExit((termId, code) => exits.push({ termId, code }));
    m.open("t-exit", tmpdir(), { shell: "/bin/sh" });
    // `exit 7` terminates the shell and surfaces the exit code.
    m.write("t-exit", "exit 7\n");
    await waitFor(() => exits.some((e) => e.termId === "t-exit"));
    expect(exits.find((e) => e.termId === "t-exit")!.code).toBe(7);
    expect(m.write("t-exit", "x")).toBe(false);
    expect(m.resize("t-exit", 80, 24)).toBe(false);
  });

  it("closeAll kills every live session", async () => {
    const m = new TerminalManager();
    const exits: string[] = [];
    m.onExit((termId) => exits.push(termId));
    m.open("a", tmpdir(), { shell: "/bin/sh" });
    m.open("b", tmpdir(), { shell: "/bin/sh" });
    m.closeAll();
    await waitFor(() => exits.includes("a") && exits.includes("b"));
    expect(m.has("a")).toBe(false);
    expect(m.has("b")).toBe(false);
  });

  it("tracks detached session metadata, resize updates, archived scrollback, and remove", async () => {
    const m = makeManager();
    const dir = mkdtempSync(join(tmpdir(), "nc-term-meta-"));
    try {
      expect(m.record("ghost")).toBeNull();
      expect(m.list()).toEqual([]);
      expect(m.remove("ghost")).toBe(false);

      const before = Date.now();
      expect(
        m.open("meta-1", dir, {
          shell: "/bin/sh",
          cols: 100,
          rows: 30,
          projectId: "proj-1",
          threadId: "thread-1",
        }),
      ).toBe(true);
      const opened = m.record("meta-1")!;
      expect(opened.id).toBe("meta-1");
      expect(opened.termId).toBe("meta-1");
      expect(opened.projectId).toBe("proj-1");
      expect(opened.threadId).toBe("thread-1");
      expect(opened.cols).toBe(100);
      expect(opened.rows).toBe(30);
      expect(opened.alive).toBe(true);
      expect(opened.exitCode).toBeNull();
      expect(typeof opened.pid).toBe("number");
      expect(opened.createdAt).toBeGreaterThanOrEqual(before);
      expect(m.list().map((r) => r.id)).toEqual(["meta-1"]);

      expect(m.resize("meta-1", 120, 40)).toBe(true);
      expect(m.record("meta-1")).toMatchObject({ cols: 120, rows: 40 });

      m.write("meta-1", "echo META_SCROLLBACK_OK\n");
      await waitFor(() => m.scrollback("meta-1").includes("META_SCROLLBACK_OK"));

      const exits: Array<{ id: string; code: number | null }> = [];
      m.onExit((id, code) => exits.push({ id, code }));
      m.write("meta-1", "exit 4\n");
      await waitFor(() => exits.some((e) => e.id === "meta-1"));
      const finished = m.record("meta-1")!;
      expect(finished.alive).toBe(false);
      expect(finished.exitCode).toBe(4);
      expect(finished.pid).toBeNull();
      expect(m.has("meta-1")).toBe(false);
      expect(m.scrollback("meta-1")).toContain("META_SCROLLBACK_OK");
      // Finished metadata stays inspectable until explicitly removed.
      expect(m.list().map((r) => r.id)).toContain("meta-1");

      expect(m.kill("meta-1")).toBe(false);
      expect(m.remove("meta-1")).toBe(true);
      expect(m.record("meta-1")).toBeNull();
      expect(m.scrollback("meta-1")).toBe("");
      expect(m.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("kill returns true for live sessions and remove forgets metadata immediately", async () => {
    const m = makeManager();
    expect(m.kill("ghost")).toBe(false);
    expect(m.open("kill-me", tmpdir(), { shell: "/bin/sh" })).toBe(true);
    expect(m.kill("kill-me")).toBe(true);
    await waitFor(() => !m.has("kill-me"));
    expect(m.record("kill-me")?.alive).toBe(false);
    expect(m.list()).toHaveLength(1);

    expect(m.open("remove-me", tmpdir(), { shell: "/bin/sh" })).toBe(true);
    expect(m.remove("remove-me")).toBe(true);
    expect(m.record("remove-me")).toBeNull();
    expect(m.list().map((r) => r.id)).toEqual(["kill-me"]);
    await waitFor(() => !m.has("remove-me"));
  });

  it("caps scrollback at the 128 KB ring buffer", async () => {
    const m = makeManager();
    m.open("t-cap", tmpdir(), { shell: "/bin/sh" });
    // ~200 KB of output through a short command line (PTY canonical input is limited).
    m.write("t-cap", "yes y | head -c 200000\n");
    await waitFor(() => m.scrollback("t-cap").length >= TERMINAL_SCROLLBACK_BYTES);
    await sleep(300);
    expect(Buffer.byteLength(m.scrollback("t-cap"), "utf8")).toBeLessThanOrEqual(TERMINAL_SCROLLBACK_BYTES);
  });

  it("command mode spawns via pty-bridge.py (never tmux), strips ELECTRON_RUN_AS_NODE, and emits real exit code", async () => {
    const m = new TerminalManager({ backend: "tmux", tmuxAvailable: true });
    managers.push(m);
    const dir = mkdtempSync(join(tmpdir(), "nc-term-cmd-"));
    const outputs: string[] = [];
    const exits: Array<{ termId: string; code: number | null }> = [];
    m.onOutput((id, data) => { if (id === "cmd-1") outputs.push(data); });
    m.onExit((termId, code) => exits.push({ termId, code }));

    try {
      const opened = m.open("cmd-1", dir, {
        command: process.execPath,
        args: [
          "-e",
          "console.log('MODE=' + (process.env.ELECTRON_RUN_AS_NODE ?? 'UNSET') + ':' + (process.env.NC_TEST_MARKER ?? 'MISSING')); process.exit(3);",
        ],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          NC_TEST_MARKER: "isolated-ok",
        },
      });
      expect(opened).toBe(true);
      expect(m.backendFor("cmd-1")).toBe("pty");

      await waitFor(() => exits.some((e) => e.termId === "cmd-1"));
      expect(exits.find((e) => e.termId === "cmd-1")?.code).toBe(3);
      expect(outputs.join("")).toContain("MODE=UNSET:isolated-ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
