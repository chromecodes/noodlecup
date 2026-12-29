import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { tmpdir as osTmpdir } from "node:os";
import {
  measureBundleSizes,
  nearestRankPercentile,
  runPerfSmoke,
} from "./perf-smoke.js";

const servers: Server[] = [];
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(osTmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function startEchoServer(status = 200): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "text/plain" });
    res.end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return `http://127.0.0.1:${addr.port}`;
}

describe("runPerfSmoke", () => {
  it("measures honest completed/failed counts and latency stats against a loopback server", async () => {
    const base = await startEchoServer();
    const res = await runPerfSmoke({ url: base, requests: 6, concurrency: 2, timeoutMs: 3000 });
    expect(res.completed).toBe(6);
    expect(res.failed).toBe(0);
    expect(res.errorRate).toBe(0);
    expect(res.statusCounts).toEqual({ "200": 6 });
    expect(res.latenciesMs).toHaveLength(6);
    expect(res.minMs).not.toBeNull();
    expect(res.p50Ms).not.toBeNull();
    expect(res.p95Ms).not.toBeNull();
    expect(res.maxMs).not.toBeNull();
    expect(res.avgMs).not.toBeNull();
    expect(res.minMs! <= res.p50Ms!).toBe(true);
    expect(res.p50Ms! <= res.p95Ms!).toBe(true);
    expect(res.p95Ms! <= res.maxMs!).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("records failures honestly when the target refuses connections", async () => {
    // Port 1 on loopback: virtually guaranteed closed; failures are honest.
    const res = await runPerfSmoke({
      url: "http://127.0.0.1:1/",
      requests: 2,
      concurrency: 1,
      timeoutMs: 2000,
    });
    expect(res.completed).toBe(0);
    expect(res.failed).toBe(2);
    expect(res.errorRate).toBe(1);
    expect(res.statusCounts).toEqual({ error: 2 });
    expect(res.minMs).toBeNull();
    expect(res.p50Ms).toBeNull();
    expect(res.p95Ms).toBeNull();
    expect(res.maxMs).toBeNull();
    expect(res.avgMs).toBeNull();
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it("rejects non-loopback targets without allowlist (SSRF guard)", async () => {
    await expect(runPerfSmoke({ url: "https://example.com/" })).rejects.toThrow(/loopback/);
  });

  it("accepts non-loopback targets only when explicitly allowlisted", async () => {
    await expect(
      runPerfSmoke({ url: "https://example.com/", allowedOrigins: ["https://other.com"] }),
    ).rejects.toThrow(/allowedOrigins/);
  });

  it("counts non-2xx statuses as failed but still reports them", async () => {
    const base = await startEchoServer(500);
    const res = await runPerfSmoke({ url: base, requests: 3, concurrency: 1 });
    expect(res.completed).toBe(0);
    expect(res.failed).toBe(3);
    expect(res.statusCounts).toEqual({ "500": 3 });
    expect(res.errorRate).toBe(1);
  });
});

describe("nearestRankPercentile", () => {
  it("uses nearest-rank over sorted values and returns null when empty", () => {
    expect(nearestRankPercentile([], 50)).toBeNull();
    expect(nearestRankPercentile([10], 95)).toBe(10);
    expect(nearestRankPercentile([1, 2, 3, 4], 50)).toBe(2); // ceil(0.5*4)=2 → idx 1
    expect(nearestRankPercentile([1, 2, 3, 4], 100)).toBe(4);
    expect(nearestRankPercentile([5, 1, 3, 2, 4], 50)).toBe(3); // sorted → idx ceil(0.5*5)-1=2
  });
});

describe("measureBundleSizes", () => {
  it("sums real raw and gzip(level 6) bytes per extension and total", () => {
    const d = tempDir("nc-bundle-");
    mkdirSync(join(d, "assets"), { recursive: true });
    const jsBody = "console.log('hello world');\n".repeat(20);
    const cssBody = ".a { color: inherit; }\n".repeat(10);
    writeFileSync(join(d, "index.js"), jsBody);
    writeFileSync(join(d, "assets", "style.css"), cssBody);
    writeFileSync(join(d, "assets", "logo.svg"), "<svg/>");

    const res = measureBundleSizes(d);
    expect(res.fileCount).toBe(3);
    expect(res.truncated).toBe(false);
    expect(res.totalBytes).toBe(jsBody.length + cssBody.length + "<svg/>".length);
    // Gzip bytes are the real zlib output, byte-for-byte comparable.
    expect(res.files.find((f) => f.path === "index.js")?.gzipBytes).toBe(
      gzipSync(Buffer.from(jsBody, "utf8"), { level: 6 }).length,
    );
    const jsBucket = res.byExtension.find((b) => b.extension === ".js");
    expect(jsBucket?.files).toBe(1);
    expect(jsBucket?.bytes).toBe(jsBody.length);
    const totalDelta = res.totalDelta;
    expect(totalDelta).toBeNull(); // no baseline yet
    expect(res.baseline).toBeNull();
  });

  it("computes exact deltas against a previous baseline snapshot", () => {
    const d = tempDir("nc-bundle-delta-");
    writeFileSync(join(d, "a.js"), "x".repeat(1000));
    const first = measureBundleSizes(d);
    const baselinePath = join(d, "..", "baseline.json");
    writeFileSync(baselinePath, JSON.stringify(first));

    writeFileSync(join(d, "b.js"), "y".repeat(500)); // +500 bytes of .js
    writeFileSync(join(d, "c.css"), "z".repeat(100)); // new extension
    const second = measureBundleSizes(d, { baselinePath });
    expect(second.baseline?.path).toBe(baselinePath);
    const total = second.totalDelta!;
    expect(total.previousBytes).toBe(1000);
    expect(total.currentBytes).toBe(1600);
    expect(total.deltaBytes).toBe(600);
    expect(total.deltaPct).toBe(60);
    const js = second.deltas.find((x) => x.extension === ".js")!;
    expect(js.previousBytes).toBe(1000);
    expect(js.deltaBytes).toBe(500);
    const css = second.deltas.find((x) => x.extension === ".css")!;
    expect(css.previousBytes).toBeNull();
    expect(css.deltaBytes).toBeNull();
    expect(css.deltaPct).toBeNull();
  });

  it("returns null deltas honestly when the baseline file is missing or malformed", () => {
    const d = tempDir("nc-bundle-base-");
    writeFileSync(join(d, "a.js"), "x");
    const missing = measureBundleSizes(d, { baselinePath: join(d, "nope.json") });
    expect(missing.baseline).toBeNull();
    expect(missing.deltas).toEqual([]);
    const bad = join(d, "bad.json");
    writeFileSync(bad, "{not json");
    const res2 = measureBundleSizes(d, { baselinePath: bad });
    expect(res2.baseline).toBeNull();
  });

  it("bounds the traversal honestly (maxEntries) and never follows directory symlinks out", () => {
    const d = tempDir("nc-bundle-bound-");
    const outside = tempDir("nc-bundle-outside-");
    writeFileSync(join(outside, "secret.txt"), "top secret");
    for (let i = 0; i < 5; i += 1) writeFileSync(join(d, `f${i}.bin`), "0123456789".repeat(i + 1));
    try {
      symlinkSync(outside, join(d, "linked"));
    } catch {
      /* symlink unsupported — bound check still covered */
    }
    const res = measureBundleSizes(d, { maxEntries: 3 });
    expect(res.files.length).toBe(3);
    expect(res.truncated).toBe(true);
    // The symlinked directory was never descended into (files only, lstat).
    expect(res.files.some((f) => f.path.includes("linked"))).toBe(false);
    expect(res.files.some((f) => f.path.includes("secret"))).toBe(false);
  });

  it("throws honestly for a missing directory", () => {
    expect(() => measureBundleSizes(join(tempDir("nc-bundle-miss-"), "nope"))).toThrow(/not found/i);
  });
});
