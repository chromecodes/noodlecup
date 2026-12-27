import { describe, expect, it } from "vitest";
import { createLineEmitter } from "./util.js";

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
