import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDevToolsActivePort, readDevToolsActivePort, waitForDevToolsActivePort } from "./cdp-port.js";

describe("CDP DevToolsActivePort discovery", () => {
  it("parses valid port + websocket path and rejects malformed content", () => {
    expect(parseDevToolsActivePort("9222\n/devtools/browser/abc-123\n")).toEqual({
      port: 9222,
      wsPath: "/devtools/browser/abc-123",
      httpUrl: "http://127.0.0.1:9222",
    });
    expect(parseDevToolsActivePort("4317\r\n/devtools/browser/x")).toMatchObject({ port: 4317 });
    expect(parseDevToolsActivePort("")).toBeNull();
    expect(parseDevToolsActivePort("0\n/devtools/browser/x")).toBeNull();
    expect(parseDevToolsActivePort("70000\n/devtools/browser/x")).toBeNull();
    expect(parseDevToolsActivePort("abc\n/devtools/browser/x")).toBeNull();
    expect(parseDevToolsActivePort("9222\nnot-a-path")).toBeNull();
    expect(parseDevToolsActivePort("9222")).toBeNull();
  });

  it("reads and waits for DevToolsActivePort in a user-data dir", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-cdp-"));
    try {
      expect(await readDevToolsActivePort(dir)).toBeNull();
      const pending = waitForDevToolsActivePort(dir, { timeoutMs: 500, pollMs: 10 });
      writeFileSync(join(dir, "DevToolsActivePort"), "51234\n/devtools/browser/test\n");
      await expect(pending).resolves.toEqual({
        port: 51234,
        wsPath: "/devtools/browser/test",
        httpUrl: "http://127.0.0.1:51234",
      });
      expect(await waitForDevToolsActivePort(dir, { timeoutMs: 15, pollMs: 5 })).toMatchObject({ port: 51234 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns null on timeout when the file never appears", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-cdp-empty-"));
    try {
      expect(await waitForDevToolsActivePort(dir, { timeoutMs: 25, pollMs: 5 })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
