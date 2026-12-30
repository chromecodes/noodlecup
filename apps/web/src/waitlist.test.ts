import { describe, expect, it } from "vitest";
import {
  normalizeWaitlistEmail,
  submitWaitlistEmail,
} from "./waitlist.js";

function jsonFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("normalizeWaitlistEmail", () => {
  it("trims, lowercases, and validates", () => {
    expect(normalizeWaitlistEmail("  Founder@Example.COM ")).toBe("founder@example.com");
    expect(normalizeWaitlistEmail("not-an-email")).toBeNull();
    expect(normalizeWaitlistEmail("a@b")).toBeNull();
    expect(normalizeWaitlistEmail("")).toBeNull();
    expect(normalizeWaitlistEmail(`${"x".repeat(250)}@example.com`)).toBeNull();
  });
});

describe("submitWaitlistEmail", () => {
  it("reports persisted:true with duplicate flag from the server body", async () => {
    const ok = await submitWaitlistEmail("a@b.co", { fetchImpl: jsonFetch(200, { ok: true, duplicate: false }) });
    expect(ok).toEqual({ ok: true, email: "a@b.co", persisted: true, duplicate: false });
    const dup = await submitWaitlistEmail("a@b.co", { fetchImpl: jsonFetch(200, { ok: true, duplicate: true }) });
    expect(dup.ok).toBe(true);
    expect(dup.ok && dup.duplicate).toBe(true);
  });

  it("accepts 201 as persisted", async () => {
    const res = await submitWaitlistEmail("a@b.co", { fetchImpl: jsonFetch(201, { ok: true }) });
    expect(res).toMatchObject({ ok: true, persisted: true });
  });

  it("reports rate limits honestly (persisted:false, rate_limited)", async () => {
    const res = await submitWaitlistEmail("a@b.co", {
      fetchImpl: jsonFetch(429, { statusCode: 429, error: "too many requests" }),
    });
    expect(res).toMatchObject({ ok: false, persisted: false, reason: "rate_limited" });
  });

  it("reports server errors honestly with the server message", async () => {
    const res = await submitWaitlistEmail("a@b.co", {
      fetchImpl: jsonFetch(500, { statusCode: 500, error: "db down" }),
    });
    expect(res).toMatchObject({ ok: false, persisted: false, reason: "server_error" });
    expect(res.ok === false && res.message).toContain("db down");
  });

  it("never fabricates success when offline (network failure → persisted:false)", async () => {
    const res = await submitWaitlistEmail("a@b.co", {
      fetchImpl: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    expect(res).toMatchObject({ ok: false, persisted: false, reason: "network_error" });
  });

  it("posts JSON { email } to the configured endpoint", async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    await submitWaitlistEmail("a@b.co", { fetchImpl, endpoint: "/api/waitlist" });
    expect(captured!.url).toBe("/api/waitlist");
    expect(captured!.init.method).toBe("POST");
    expect(captured!.init.body).toBe(JSON.stringify({ email: "a@b.co" }));
  });
});
