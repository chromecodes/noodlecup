import { describe, expect, it } from "vitest";
import { createLineEmitter, createStderrTail } from "./util.js";

describe("createLineEmitter", () => {
  it("buffers partial chunks, splits CRLF/LF lines, and flushes trailing text", () => {
    const lines: string[] = [];
    const emitter = createLineEmitter();
    const unsub = emitter.subscribe((line) => lines.push(line));

    emitter.push("Update avail");
    emitter.push("able: 1.0.0 -> 1.1.0\r\n");
    emitter.push("second line");
    expect(lines).toEqual(["Update available: 1.0.0 -> 1.1.0"]);

    emitter.flush();
    expect(lines).toEqual(["Update available: 1.0.0 -> 1.1.0", "second line"]);

    unsub();
    emitter.push("ignored\n");
    expect(lines).toHaveLength(2);
  });

  it("caps runaway partial buffers safely", () => {
    const lines: string[] = [];
    const emitter = createLineEmitter(16);
    emitter.subscribe((line) => lines.push(line));
    emitter.push("x".repeat(40));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(16);
  });
});

describe("createStderrTail", () => {
  it("bounds buffer and line count and redacts secrets", () => {
    const tail = createStderrTail({ maxBytes: 240, maxLines: 3 });
    expect(tail.format()).toBeNull();
    tail.push("line 1\nline 2\nline 3\n");
    tail.push("auth Bearer eyJhbGciOi.payload.sig\n");
    tail.push("key sk-secret123456789\n");
    tail.push("db postgres://admin:hunter2@db.local:5432/app\n");
    const out = tail.format();
    expect(out).not.toBeNull();
    expect(out!).not.toContain("eyJhbGciOi");
    expect(out!).not.toContain("sk-secret123456789");
    expect(out!).not.toContain("hunter2");
    expect(out!).toContain("Bearer [REDACTED]");
    expect(out!).toContain("key [REDACTED]");
    expect(out!).toContain("postgres://admin:***@db.local:5432/app");
    expect(out!.split("\n")).toHaveLength(3);
    tail.clear();
    expect(tail.format()).toBeNull();
  });

  it("caps formatted snippet length", () => {
    const tail = createStderrTail({ maxBytes: 4096, maxLines: 8 });
    tail.push("x".repeat(1000));
    const out = tail.format(64);
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(64);
  });
});
