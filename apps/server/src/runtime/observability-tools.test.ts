import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SENTRY_TOKEN_SECRET_REF,
  fetchSentryIssues,
  mapSentryIssue,
  nearestRankPercentile,
  normalizeOtelPayload,
  summarizeNormalizedSpans,
  summarizeOtelData,
  validateSentryBaseUrl,
} from "./observability-tools.js";
import { createSecretStore, type SecretStore } from "../secrets/store.js";

async function withTempSecretStore(
  token: string | null,
  fn: (store: SecretStore, dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-obs-"));
  const store = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
  if (token !== null) await store.set(SENTRY_TOKEN_SECRET_REF, token);
  try {
    await fn(store, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("validateSentryBaseUrl", () => {
  it("defaults to https://sentry.io and enforces HTTPS", () => {
    expect(validateSentryBaseUrl(undefined).toString()).toBe("https://sentry.io/");
    expect(validateSentryBaseUrl("http://127.0.0.1:9000").toString()).toBe("http://127.0.0.1:9000/");
    expect(() => validateSentryBaseUrl("http://sentry.example.com")).toThrow(/HTTPS/);
    expect(() => validateSentryBaseUrl("ftp://sentry.io")).toThrow(/HTTPS/);
    expect(() => validateSentryBaseUrl("https://sentry.io/api/0")).toThrow(/path/);
  });
});

describe("fetchSentryIssues", () => {
  it("returns configured:false without hitting HTTP when the org is missing", async () => {
    await withTempSecretStore("sh-token", async (store) => {
      let called = 0;
      const res = await fetchSentryIssues({ secretStore: store, fetchImpl: () => { called += 1; return Promise.resolve(jsonRes([])); } });
      expect(res).toMatchObject({ ok: false, configured: false, issues: [] });
      expect(res.error).toMatch(/org/i);
      expect(called).toBe(0);
    });
  });

  it("returns configured:false when the secret ref is empty or the store is absent", async () => {
    await withTempSecretStore(null, async (store) => {
      const res = await fetchSentryIssues({ secretStore: store, org: "acme" });
      expect(res).toMatchObject({ ok: false, configured: false, issues: [] });
      expect(res.error).toMatch(/not configured/);
    });
    const res = await fetchSentryIssues({ org: "acme" });
    expect(res).toMatchObject({ ok: false, configured: false, issues: [] });
    expect(res.error).toMatch(/SecretStore/);
  });

  it("queries the project issues endpoint with a Bearer token and maps real fields", async () => {
    await withTempSecretStore("supersecret-token", async (store) => {
      const seen: { url: string; auth: string | undefined }[] = [];
      const res = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        project: "web",
        limit: 2,
        fetchImpl: async (url, init) => {
          seen.push({ url: String(url), auth: (init?.headers as Record<string, string>).authorization });
          return jsonRes([
            {
              id: "1",
              shortId: "WEB-1",
              title: "TypeError: x is undefined",
              level: "error",
              status: "unresolved",
              count: "17",
              userCount: "3",
              firstSeen: "2025-01-01T00:00:00Z",
              lastSeen: "2025-01-02T00:00:00Z",
              permalink: "https://sentry.io/organizations/acme/issues/1/",
            },
            { id: "2", shortId: "WEB-2", title: "Timeout" },
          ]);
        },
      });
      expect(res.ok).toBe(true);
      expect(res.configured).toBe(true);
      expect(res.issues).toHaveLength(2);
      expect(seen[0]!.url).toContain("/api/0/projects/acme/web/issues/?limit=2");
      expect(seen[0]!.auth).toBe("Bearer supersecret-token");
      expect(res.issues[0]).toEqual({
        id: "1",
        shortId: "WEB-1",
        title: "TypeError: x is undefined",
        level: "error",
        status: "unresolved",
        count: "17",
        userCount: "3",
        firstSeen: "2025-01-01T00:00:00Z",
        lastSeen: "2025-01-02T00:00:00Z",
        permalink: "https://sentry.io/organizations/acme/issues/1/",
      });
      expect(res.issues[1]!.level).toBeNull();
      expect(res.issues[1]!.count).toBeNull();
    });
  });

  it("uses the organizations endpoint when no project is given", async () => {
    await withTempSecretStore("t", async (store) => {
      const res = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        query: "level:error",
        fetchImpl: async (url) => {
          expect(String(url)).toContain("/api/0/organizations/acme/issues/");
          expect(String(url)).toContain("query=level%3Aerror");
          return jsonRes([]);
        },
      });
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it("redacts the token from HTTP error messages", async () => {
    await withTempSecretStore("supersecret-token", async (store) => {
      const res = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        fetchImpl: async () => jsonRes({ detail: "Invalid token supersecret-token" }, 401),
      });
      expect(res.ok).toBe(false);
      expect(res.configured).toBe(true);
      expect(res.error).not.toContain("supersecret-token");
      expect(res.error).toContain("401");
    });
  });

  it("reports honest errors for non-JSON bodies and fetch failures", async () => {
    await withTempSecretStore("t", async (store) => {
      const res = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        fetchImpl: async () => new Response("<html>gateway</html>", { status: 200 }),
      });
      expect(res.error).toMatch(/non-JSON/);
      const res2 = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        fetchImpl: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      });
      expect(res2.ok).toBe(false);
      expect(res2.error).toMatch(/ECONNREFUSED/);
      const res3 = await fetchSentryIssues({
        secretStore: store,
        org: "acme",
        fetchImpl: async () => jsonRes({ not: "an array" }),
      });
      expect(res3.error).toMatch(/unexpected payload/);
    });
  });
});

describe("mapSentryIssue + nearestRankPercentile", () => {
  it("maps absent fields to null", () => {
    expect(mapSentryIssue("not-an-object")).toEqual({
      id: null,
      shortId: null,
      title: null,
      level: null,
      status: null,
      count: null,
      userCount: null,
      firstSeen: null,
      lastSeen: null,
      permalink: null,
    });
  });

  it("uses nearest-rank (ceil(p*n)-1) not interpolation", () => {
    expect(nearestRankPercentile([], 50)).toBeNull();
    expect(nearestRankPercentile([1, 2, 3, 4], 50)).toBe(2); // ceil(2)-1 = index 1
    expect(nearestRankPercentile([1, 2, 3, 4], 95)).toBe(4); // ceil(3.8)-1 = index 3
    expect(nearestRankPercentile([10], 95)).toBe(10);
    expect(nearestRankPercentile([5, 1, 3, 2, 4], 50)).toBe(3);
  });
});

describe("normalizeOtelPayload", () => {
  it("walks OTLP resourceSpans and derives durations from unix nano timestamps", () => {
    const spans = normalizeOtelPayload({
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  name: "GET /users",
                  startTimeUnixNano: "1000000000",
                  endTimeUnixNano: "1150000000",
                  status: { code: "ERROR" },
                },
                {
                  name: "db.query",
                  startTimeUnixNano: "1000000000",
                  endTimeUnixNano: "1040000000",
                },
              ],
            },
          ],
        },
      ],
    });
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ name: "GET /users", serviceName: "api", durationMs: 150, isError: true });
    expect(spans[1]).toMatchObject({ name: "db.query", serviceName: "api", durationMs: 40, isError: false });
  });

  it("walks Jaeger data[].spans with µs durations and process service names", () => {
    const spans = normalizeOtelPayload({
      data: [
        {
          processes: { p1: { serviceName: "worker" } },
          spans: [
            { operationName: "resize", duration: 2500, processID: "p1", tags: [{ key: "error", value: true }] },
            { operationName: "queue.pop", duration: 100, processID: "p1" },
          ],
        },
      ],
    });
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ name: "resize", serviceName: "worker", durationMs: 2.5, isError: true });
    expect(spans[1]).toMatchObject({ name: "queue.pop", durationMs: 0.1, isError: false });
  });

  it("accepts flat span arrays with status:'error' and direct durationMs", () => {
    const spans = normalizeOtelPayload([
      { name: "a", durationMs: 12, status: "error" },
      { name: "b", durationMs: 5 },
    ]);
    expect(spans).toHaveLength(2);
    expect(spans[0]!.isError).toBe(true);
  });
});

describe("summarizeNormalizedSpans", () => {
  it("computes honest counts, nearest-rank percentiles, and slowest spans", () => {
    const spans = normalizeOtelPayload([
      { name: "slow", durationMs: 900, status: { code: "ERROR" } },
      { name: "mid", durationMs: 200 },
      { name: "fast", durationMs: 10 },
      { name: "no-duration" },
    ]);
    const s = summarizeNormalizedSpans(spans, 2);
    expect(s.spanCount).toBe(4);
    expect(s.errorCount).toBe(1);
    expect(s.p50Ms).toBe(200);
    expect(s.p95Ms).toBe(900);
    expect(s.slowestSpans).toEqual([
      { name: "slow", serviceName: null, durationMs: 900 },
      { name: "mid", serviceName: null, durationMs: 200 },
    ]);
  });

  it("returns zeros and nulls for empty input", () => {
    const s = summarizeNormalizedSpans([]);
    expect(s).toEqual({ spanCount: 0, errorCount: 0, p50Ms: null, p95Ms: null, slowestSpans: [] });
  });
});

describe("summarizeOtelData", () => {
  it("summarizes bounded spans input without any network call", async () => {
    let called = 0;
    const res = await summarizeOtelData({
      spans: [{ name: "a", durationMs: 100 }, { name: "b", durationMs: 20, status: "error" }],
      fetchImpl: () => { called += 1; return Promise.resolve(jsonRes({})); },
    });
    expect(called).toBe(0);
    expect(res).toMatchObject({ ok: true, source: "input", spanCount: 2, errorCount: 1, p50Ms: 20, p95Ms: 100 });
  });

  it("accepts spansJson and rejects invalid JSON honestly", async () => {
    const res = await summarizeOtelData({ spansJson: '[{"name":"x","durationMs":5}]' });
    expect(res.ok).toBe(true);
    expect(res.spanCount).toBe(1);
    const bad = await summarizeOtelData({ spansJson: "{not json" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/not valid JSON/);
  });

  it("requires spans or endpoint", async () => {
    const res = await summarizeOtelData({});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Provide either/);
  });

  it("blocks remote endpoints unless allowRemote is explicitly true", async () => {
    let called = 0;
    const blocked = await summarizeOtelData({
      endpoint: "https://tempo.example.com/api/search",
      fetchImpl: () => { called += 1; return Promise.resolve(jsonRes({})); },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/loopback/i);
    expect(called).toBe(0);

    const allowed = await summarizeOtelData({
      endpoint: "https://tempo.example.com/api/search",
      allowRemote: true,
      fetchImpl: async () => jsonRes({ data: [{ spans: [{ operationName: "edge", duration: 4000 }] }] }),
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.source).toBe("endpoint");
    expect(allowed.p50Ms).toBe(4);
  });

  it("rejects non-http protocols on endpoints", async () => {
    const res = await summarizeOtelData({ endpoint: "file:///etc/passwd", allowRemote: true });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unsupported protocol/);
  });

  it("attaches a SecretStore bearer token and redacts it from errors", async () => {
    await withTempSecretStore("trace-secret-token", async (store) => {
      const seen: string[] = [];
      const ok = await summarizeOtelData({
        endpoint: "http://127.0.0.1:3200/api/search",
        secretStore: store,
        tokenRef: SENTRY_TOKEN_SECRET_REF,
        fetchImpl: async (_url, init) => {
          seen.push(String((init?.headers as Record<string, string>).authorization));
          return jsonRes({ data: [{ spans: [{ operationName: "s", duration: 1000 }] }] });
        },
      });
      expect(ok.ok).toBe(true);
      expect(seen).toEqual(["Bearer trace-secret-token"]);

      const fail = await summarizeOtelData({
        endpoint: "http://127.0.0.1:3200/api/search",
        secretStore: store,
        tokenRef: SENTRY_TOKEN_SECRET_REF,
        fetchImpl: async () => jsonRes({ message: "bad token trace-secret-token" }, 500),
      });
      expect(fail.ok).toBe(false);
      expect(fail.error).not.toContain("trace-secret-token");
      expect(fail.error).toContain("500");
    });
  });

  it("reports honestly when the payload has no recognizable spans", async () => {
    const res = await summarizeOtelData({ spans: { hello: "world" } });
    expect(res.ok).toBe(false);
    expect(res.spanCount).toBe(0);
    expect(res.p50Ms).toBeNull();
    expect(res.error).toMatch(/No spans found/);
  });
});
