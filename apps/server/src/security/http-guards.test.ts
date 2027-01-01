import { describe, it, expect, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
  DEFAULT_RATE_LIMIT_RULES,
  NATIVE_MOBILE_ORIGINS,
  SlidingWindowRateLimiter,
  WAITLIST_RATE_LIMIT,
  frameOptionForPath,
  installHttpGuards,
  isExplicitlyAllowedOrigin,
  isHostHeaderAllowed,
  isLoopbackHostname,
  isLoopbackListenAddress,
  isOriginAllowed,
  matchRateLimitRule,
  normalizeOrigin,
  parseAllowedHosts,
  parseHostHeader,
  parseOriginList,
  securityHeadersForPath,
} from "./http-guards.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.close().catch(() => {});
  }
});

function makeApp(preHandlerInject?: (app: FastifyInstance) => void) {
  const app = Fastify();
  apps.push(app);
  const limiter = installHttpGuards(app);
  app.get("/api/ping", async () => ({ ok: true }));
  app.get("/api/preview/frame", async () => ({ ok: true }));
  app.get("/other", async () => ({ ok: true }));
  app.post("/api/waitlist", async () => ({ ok: true, duplicate: false }));
  app.post("/api/write", async () => ({ ok: true }));
  app.post("/api/secrets/requests/:id/fulfill", async () => ({ ok: true }));
  app.post("/api/mcp/expose/rotate-token", async () => ({ ok: true }));
  app.post("/api/connections/ssh/:id/exec", async () => ({ ok: true }));
  app.post("/mcp", async () => ({ ok: true }));
  preHandlerInject?.(app);
  return { app, limiter };
}

describe("pure host/origin helpers", () => {
  it("identifies loopback hostnames", () => {
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("app.localhost")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("127.8.9.10")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("example.com")).toBe(false);
    expect(isLoopbackHostname("localhost.evil.com")).toBe(false);
  });

  it("parses Host headers (IPv4, bracketed IPv6, ports) and rejects malformed input", () => {
    expect(parseHostHeader("127.0.0.1:4317")).toEqual({ hostname: "127.0.0.1", port: "4317" });
    expect(parseHostHeader("Example.COM")).toEqual({ hostname: "example.com", port: null });
    expect(parseHostHeader("[::1]:4317")).toEqual({ hostname: "::1", port: "4317" });
    expect(parseHostHeader("[::1]")).toEqual({ hostname: "::1", port: null });
    expect(parseHostHeader("::1")).toBeNull();
    expect(parseHostHeader("host:99999")).toBeNull();
    expect(parseHostHeader("host:abc")).toBeNull();
    expect(parseHostHeader("bad host")).toBeNull();
    expect(parseHostHeader("http://x")).toBeNull();
    expect(parseHostHeader("")).toBeNull();
  });

  it("allows loopback, Tailscale MagicDNS, missing Host, and explicit allowlist entries", () => {
    expect(isHostHeaderAllowed(undefined)).toBe(true);
    expect(isHostHeaderAllowed(null)).toBe(true);
    expect(isHostHeaderAllowed("")).toBe(true);
    expect(isHostHeaderAllowed("127.0.0.1:4317")).toBe(true);
    expect(isHostHeaderAllowed("localhost:5173")).toBe(true);
    expect(isHostHeaderAllowed("[::1]:4317")).toBe(true);
    expect(isHostHeaderAllowed("box.tailnet.ts.net")).toBe(true);
    expect(isHostHeaderAllowed("box.tailnet.ts.net:443")).toBe(true);
    expect(isHostHeaderAllowed("evil.example")).toBe(false);
    expect(isHostHeaderAllowed(".ts.net")).toBe(false);
    expect(isHostHeaderAllowed("my.lan:4317", { allowedHosts: ["my.lan"] })).toBe(true);
    expect(isHostHeaderAllowed("my.lan:8080", { allowedHosts: ["my.lan:4317"] })).toBe(false);
    expect(isHostHeaderAllowed("my.lan:4317", { allowedHosts: ["my.lan:4317"] })).toBe(true);
    expect(parseAllowedHosts(" A.example , ,b.example:4317 ")).toEqual(["a.example", "b.example:4317"]);
  });

  it("guards mutating Origin headers against CSRF while allowing dev/desktop/allowlisted origins", () => {
    expect(isOriginAllowed(undefined, { hostHeader: "127.0.0.1:4317" })).toBe(true);
    expect(isOriginAllowed("", { hostHeader: "127.0.0.1:4317" })).toBe(true);
    expect(isOriginAllowed("null")).toBe(true);
    expect(isOriginAllowed("file://")).toBe(true);
    expect(
      isOriginAllowed("http://127.0.0.1:4317", { hostHeader: "127.0.0.1:4317" }),
    ).toBe(true);
    expect(
      isOriginAllowed("http://localhost:5173", { hostHeader: "127.0.0.1:4317" }),
    ).toBe(true);
    expect(
      isOriginAllowed("http://127.0.0.1:4317", { hostHeader: "x.ts.net" }),
    ).toBe(true);
    // Reverse-proxied HTTPS Host without port accepts implicit 443.
    expect(isOriginAllowed("https://box.ts.net", { hostHeader: "box.ts.net" })).toBe(true);
    expect(isOriginAllowed("http://box.ts.net:8080", { hostHeader: "box.ts.net" })).toBe(false);
    expect(isOriginAllowed("http://evil.example", { hostHeader: "127.0.0.1:4317" })).toBe(false);
    expect(
      isOriginAllowed("https://evil.example", { hostHeader: "127.0.0.1:4317" }),
    ).toBe(false);
    expect(
      isOriginAllowed("http://allowed.example", {
        hostHeader: "127.0.0.1:4317",
        allowedOrigins: ["http://allowed.example/"],
      }),
    ).toBe(true);
    expect(isOriginAllowed("not a url")).toBe(false);
    expect(isOriginAllowed("ftp://127.0.0.1:5173")).toBe(false);
    // Exact allowlist entries pass for any scheme (Capacitor WebView origins).
    expect(
      isOriginAllowed("capacitor://localhost", { allowedOrigins: ["capacitor://localhost"] }),
    ).toBe(true);
    expect(
      isOriginAllowed("https://localhost", { allowedOrigins: [...NATIVE_MOBILE_ORIGINS] }),
    ).toBe(true);
    // Unknown custom schemes are still rejected even with an allowlist present.
    expect(isOriginAllowed("myapp://localhost", { allowedOrigins: ["capacitor://localhost"] })).toBe(
      false,
    );
    expect(normalizeOrigin(" HTTP://Example.COM/ ")).toBe("http://example.com");
    expect(parseOriginList("http://a.test/, http://b.test")).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
  });

  it("matches explicit allowlist origins strictly for scoped CORS reflection", () => {
    expect(isExplicitlyAllowedOrigin(undefined, ["https://localhost"])).toBeNull();
    expect(isExplicitlyAllowedOrigin(null, ["https://localhost"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("", ["https://localhost"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("null", ["https://localhost", "null"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("file://", ["https://localhost", "file://"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("https://localhost", [])).toBeNull();
    expect(isExplicitlyAllowedOrigin("https://localhost", ["*"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("https://localhost", ["https://localhost"])).toBe(
      "https://localhost",
    );
    expect(isExplicitlyAllowedOrigin(" HTTPS://LocalHost/ ", ["https://localhost/"])).toBe(
      "https://localhost",
    );
    expect(isExplicitlyAllowedOrigin("https://localhost/path", ["https://localhost"])).toBeNull();
    expect(
      isExplicitlyAllowedOrigin("https://sub.example.com", ["https://*.example.com"]),
    ).toBe("https://sub.example.com");
    expect(
      isExplicitlyAllowedOrigin("https://evil.example", ["https://localhost", "https://*.example.com"]),
    ).toBeNull();
    // Exact allowlist entries are honored for any scheme (Capacitor iOS origin;
    // its URL.origin is null in Node, so the raw normalized origin is reflected).
    expect(
      isExplicitlyAllowedOrigin("capacitor://localhost", ["https://localhost", "capacitor://localhost"]),
    ).toBe("capacitor://localhost");
    // …but only when literally listed; unlisted custom schemes stay denied.
    expect(isExplicitlyAllowedOrigin("capacitor://localhost", ["https://localhost"])).toBeNull();
    expect(isExplicitlyAllowedOrigin("myapp://localhost", ["https://localhost"])).toBeNull();
    // Wildcards never match custom schemes.
    expect(
      isExplicitlyAllowedOrigin("capacitor://localhost", ["capacitor://*.example.com"]),
    ).toBeNull();
    expect(NATIVE_MOBILE_ORIGINS).toEqual(["https://localhost", "capacitor://localhost"]);
  });

  it("auto-allows exact native Capacitor origins with full CORS when Mobile Connect is enabled", async () => {
    const app = Fastify();
    apps.push(app);
    // Simulates app.ts: native origins join the dynamic allowlist only while
    // Mobile Connect (mobileAuth.enabled) is on — zero env vars required.
    let mobileConnectEnabled = true;
    installHttpGuards(app, {
      getAllowedOrigins: () => (mobileConnectEnabled ? [...NATIVE_MOBILE_ORIGINS] : []),
    });
    app.get("/api/ping", async () => ({ ok: true }));
    app.post("/api/write", async () => ({ ok: true }));
    app.patch("/api/write", async () => ({ ok: true }));
    app.delete("/api/write", async () => ({ ok: true }));

    for (const origin of NATIVE_MOBILE_ORIGINS) {
      // OPTIONS preflight -> 204 with exact reflection, never "*".
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/api/write",
        headers: { host: "127.0.0.1:4317", origin, "access-control-request-method": "POST" },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(origin);
      expect(preflight.headers["access-control-allow-origin"]).not.toBe("*");
      expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
      expect(preflight.headers["vary"]).toBe("Origin");

      // Real GET/POST/PATCH/DELETE responses carry the same complete CORS grant.
      for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
        const res = await app.inject({
          method,
          url: method === "GET" ? "/api/ping" : "/api/write",
          headers: { host: "127.0.0.1:4317", origin },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers["access-control-allow-origin"]).toBe(origin);
        expect(res.headers["access-control-allow-origin"]).not.toBe("*");
        expect(res.headers["access-control-allow-credentials"]).toBe("true");
        expect(res.headers["vary"]).toBe("Origin");
      }
    }

    // Unknown custom scheme is never granted (not in the allowlist).
    const unknown = await app.inject({
      method: "POST",
      url: "/api/write",
      headers: { host: "127.0.0.1:4317", origin: "myapp://localhost" },
    });
    expect(unknown.statusCode).toBe(403);
    expect(unknown.headers["access-control-allow-origin"]).toBeUndefined();

    // Disabling Mobile Connect removes the native origins entirely.
    mobileConnectEnabled = false;
    const disabled = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "127.0.0.1:4317", origin: "https://localhost" },
    });
    expect(disabled.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("accepts Tailscale Serve MagicDNS Host headers with non-443 ports", async () => {
    const { app } = makeApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "hameed-ideapad-gaming-3-15ihu6.tail0b74af.ts.net:8443" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("classifies listen addresses and security headers per path", () => {
    expect(isLoopbackListenAddress(null)).toBe(true);
    expect(isLoopbackListenAddress(undefined)).toBe(true);
    expect(isLoopbackListenAddress("\\0")).toBe(true);
    expect(isLoopbackListenAddress({ address: "127.0.0.1" })).toBe(true);
    expect(isLoopbackListenAddress({ address: "::1" })).toBe(true);
    expect(isLoopbackListenAddress({ address: "0.0.0.0" })).toBe(false);
    expect(isLoopbackListenAddress({ address: "192.168.1.5" })).toBe(false);

    expect(frameOptionForPath("/preview")).toBe("SAMEORIGIN");
    expect(frameOptionForPath("/api/preview/frame?x=1")).toBe("SAMEORIGIN");
    expect(frameOptionForPath("/api/ping")).toBe("DENY");
    expect(securityHeadersForPath("/api/ping?x=1")).toEqual({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    });
    expect(securityHeadersForPath("/mcp")).toMatchObject({ "Cache-Control": "no-store" });
    expect(securityHeadersForPath("/mcp/extra")).not.toHaveProperty("Cache-Control");
    expect(securityHeadersForPath("/other")).not.toHaveProperty("Cache-Control");
  });

  it("matches per-bucket rate limit rules", () => {
    expect(WAITLIST_RATE_LIMIT).toBe(10);
    expect(matchRateLimitRule("POST", "/api/waitlist")).toMatchObject({ bucket: "waitlist", limit: 10 });
    expect(matchRateLimitRule("GET", "/api/waitlist")).toBeNull();
    expect(matchRateLimitRule("GET", "/api/secrets")).toMatchObject({ bucket: "secrets" });
    expect(matchRateLimitRule("POST", "/api/secrets/x")).toMatchObject({ bucket: "secrets" });
    expect(matchRateLimitRule("POST", "/api/mcp/expose/rotate-token")).toMatchObject({
      bucket: "mcp-token",
      limit: 5,
    });
    expect(matchRateLimitRule("POST", "/api/connections/ssh/h1/exec")).toMatchObject({
      bucket: "ssh-exec",
      limit: 20,
    });
    expect(matchRateLimitRule("POST", "/mcp")).toMatchObject({ bucket: "mcp-http", limit: 60 });
    expect(DEFAULT_RATE_LIMIT_RULES.length).toBe(5);
  });

  it("SlidingWindowRateLimiter enforces the cap per key and slides after the window", () => {
    const limiter = new SlidingWindowRateLimiter();
    const rule = { limit: 2, windowMs: 1000 };
    expect(limiter.consume("a", rule, 100).allowed).toBe(true);
    expect(limiter.consume("a", rule, 200)).toEqual({ allowed: true, remaining: 0, retryAfterSec: 0 });
    const denied = limiter.consume("a", rule, 300);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSec).toBe(1);
    // Another key is unaffected.
    expect(limiter.consume("b", rule, 300).allowed).toBe(true);
    // After the oldest hit leaves the window, "a" is allowed again.
    expect(limiter.consume("a", rule, 1101).allowed).toBe(true);
    limiter.reset();
    expect(limiter.size()).toBe(0);
  });

  it("SlidingWindowRateLimiter.resetPrefix only clears matching buckets", () => {
    const limiter = new SlidingWindowRateLimiter();
    const rule = { limit: 1, windowMs: 1000 };
    expect(limiter.consume("relay-handshake:a", rule, 100).allowed).toBe(true);
    expect(limiter.consume("relay-handshake:b", rule, 100).allowed).toBe(true);
    expect(limiter.consume("mobile-pair:1.2.3.4", rule, 100).allowed).toBe(true);
    limiter.resetPrefix("relay-handshake:");
    expect(limiter.consume("relay-handshake:a", rule, 200).allowed).toBe(true);
    expect(limiter.consume("relay-handshake:b", rule, 200).allowed).toBe(true);
    expect(limiter.consume("mobile-pair:1.2.3.4", rule, 200).allowed).toBe(false);
  });
});

describe("installHttpGuards Fastify hooks", () => {
  it("sets security headers on responses, with SAMEORIGIN only on preview paths", async () => {
    const { app } = makeApp();
    const api = await app.inject({ method: "GET", url: "/api/ping" });
    expect(api.statusCode).toBe(200);
    expect(api.headers["x-content-type-options"]).toBe("nosniff");
    expect(api.headers["x-frame-options"]).toBe("DENY");
    expect(api.headers["referrer-policy"]).toBe("no-referrer");
    expect(api.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(api.headers["cache-control"]).toBe("no-store");

    const preview = await app.inject({ method: "GET", url: "/api/preview/frame" });
    expect(preview.headers["x-frame-options"]).toBe("SAMEORIGIN");

    const other = await app.inject({ method: "GET", url: "/other" });
    expect(other.headers["x-frame-options"]).toBe("DENY");
    expect(other.headers["cache-control"]).toBeUndefined();
  });

  it("rejects unexpected Host headers when loopback-bound and allows allowlisted/Tailscale hosts", async () => {
    const { app } = makeApp();
    const denied = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "evil.example" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ statusCode: 403, error: "forbidden host" });

    const local = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "127.0.0.1:4317" },
    });
    expect(local.statusCode).toBe(200);

    const tailscale = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "box.tailnet.ts.net" },
    });
    expect(tailscale.statusCode).toBe(200);

    // Simulate a wildcard LAN bind where the Host guard is intentionally off.
    const lanApp = Fastify();
    apps.push(lanApp);
    installHttpGuards(lanApp, { enforceHostGuard: () => false });
    lanApp.get("/x", async () => ({ ok: true }));
    const lan = await lanApp.inject({ method: "GET", url: "/x", headers: { host: "evil.example" } });
    expect(lan.statusCode).toBe(200);

    const allowlisted = Fastify();
    apps.push(allowlisted);
    installHttpGuards(allowlisted, { allowedHosts: ["my.lan:4317"] });
    allowlisted.get("/x", async () => ({ ok: true }));
    expect(
      (
        await allowlisted.inject({
          method: "GET",
          url: "/x",
          headers: { host: "my.lan:4317" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await allowlisted.inject({
          method: "GET",
          url: "/x",
          headers: { host: "my.lan:9999" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("rejects cross-origin mutating requests but allows absent/same-origin/loopback-dev origins", async () => {
    const { app } = makeApp();
    expect((await app.inject({ method: "POST", url: "/api/write" })).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/write",
          headers: { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/write",
          headers: { host: "127.0.0.1:4317", origin: "http://localhost:5173" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/write",
          headers: { host: "127.0.0.1:4317", origin: "null" },
        })
      ).statusCode,
    ).toBe(200);
    const denied = await app.inject({
      method: "POST",
      url: "/api/write",
      headers: { host: "127.0.0.1:4317", origin: "http://evil.example" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ statusCode: 403, error: "cross-origin request rejected" });
    // GET is not a mutating method.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/ping",
          headers: { host: "127.0.0.1:4317", origin: "http://evil.example" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("returns 429 with Retry-After once the waitlist bucket is exhausted", async () => {
    const { app } = makeApp();
    for (let i = 0; i < WAITLIST_RATE_LIMIT; i++) {
      const res = await app.inject({ method: "POST", url: "/api/waitlist", payload: {} });
      expect(res.statusCode).toBe(200);
    }
    const limited = await app.inject({ method: "POST", url: "/api/waitlist", payload: {} });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(limited.json()).toEqual({ statusCode: 429, error: "too many requests" });
    // Other buckets are unaffected.
    expect(
      (await app.inject({ method: "POST", url: "/api/mcp/expose/rotate-token" })).statusCode,
    ).toBe(200);
  });

  it("uses an injectable clock for sliding-window expiry", async () => {
    const app = Fastify();
    apps.push(app);
    let now = 1_000;
    const limiter = installHttpGuards(app, { now: () => now });
    app.post("/api/waitlist", async () => ({ ok: true }));
    for (let i = 0; i < WAITLIST_RATE_LIMIT; i++) {
      expect(
        (await app.inject({ method: "POST", url: "/api/waitlist", payload: {} })).statusCode,
      ).toBe(200);
    }
    expect(
      (await app.inject({ method: "POST", url: "/api/waitlist", payload: {} })).statusCode,
    ).toBe(429);
    now += 60_001;
    expect(
      (await app.inject({ method: "POST", url: "/api/waitlist", payload: {} })).statusCode,
    ).toBe(200);
    expect(limiter.size()).toBeGreaterThan(0);
  });

  it("handles scoped CORS OPTIONS preflight and reflection strictly for explicitly allowed origins", async () => {
    const app = Fastify();
    apps.push(app);
    installHttpGuards(app, {
      allowedOrigins: ["https://localhost", "capacitor://localhost"],
    });
    app.get("/api/ping", async () => ({ ok: true }));
    app.post("/api/write", async () => ({ ok: true }));

    // Explicit allowed origin preflight -> 204 with exact reflection (never "*")
    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/write",
      headers: {
        host: "127.0.0.1:4317",
        origin: "https://localhost",
        "access-control-request-method": "POST",
        "access-control-request-headers": "Authorization, Content-Type",
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://localhost");
    expect(preflight.headers["access-control-allow-origin"]).not.toBe("*");
    expect(preflight.headers["access-control-allow-methods"]).toBe(
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    );
    expect(preflight.headers["access-control-allow-headers"]).toContain("Authorization");
    expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
    expect(preflight.headers["access-control-max-age"]).toBe("600");
    expect(preflight.headers["vary"]).toBe("Origin");

    // Actual GET and POST with explicitly allowed origin include reflected CORS headers
    const getAllowed = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "127.0.0.1:4317", origin: "https://localhost" },
    });
    expect(getAllowed.statusCode).toBe(200);
    expect(getAllowed.headers["access-control-allow-origin"]).toBe("https://localhost");
    expect(getAllowed.headers["access-control-allow-credentials"]).toBe("true");
    expect(getAllowed.headers["vary"]).toBe("Origin");
    expect(getAllowed.headers["x-content-type-options"]).toBe("nosniff");
    expect(getAllowed.headers["x-frame-options"]).toBe("DENY");
    expect(getAllowed.headers["referrer-policy"]).toBe("no-referrer");
    expect(getAllowed.headers["cross-origin-resource-policy"]).toBe("same-origin");

    const postAllowed = await app.inject({
      method: "POST",
      url: "/api/write",
      headers: { host: "127.0.0.1:4317", origin: "https://localhost" },
    });
    expect(postAllowed.statusCode).toBe(200);
    expect(postAllowed.headers["access-control-allow-origin"]).toBe("https://localhost");
    expect(postAllowed.headers["access-control-allow-credentials"]).toBe("true");
    expect(postAllowed.headers["vary"]).toBe("Origin");

    // Disallowed origin gets NO CORS grant and mutating POST still returns 403
    const evilPreflight = await app.inject({
      method: "OPTIONS",
      url: "/api/write",
      headers: {
        host: "127.0.0.1:4317",
        origin: "https://evil.example",
        "access-control-request-method": "POST",
      },
    });
    expect(evilPreflight.statusCode).not.toBe(204);
    expect(evilPreflight.headers["access-control-allow-origin"]).toBeUndefined();

    const evilGet = await app.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "127.0.0.1:4317", origin: "https://evil.example" },
    });
    expect(evilGet.headers["access-control-allow-origin"]).toBeUndefined();

    const evilPost = await app.inject({
      method: "POST",
      url: "/api/write",
      headers: { host: "127.0.0.1:4317", origin: "https://evil.example" },
    });
    expect(evilPost.statusCode).toBe(403);
    expect(evilPost.headers["access-control-allow-origin"]).toBeUndefined();

    // Empty allowedOrigins does NOT reflect https://localhost
    const emptyApp = Fastify();
    apps.push(emptyApp);
    installHttpGuards(emptyApp, { allowedOrigins: [] });
    emptyApp.get("/api/ping", async () => ({ ok: true }));
    emptyApp.post("/api/write", async () => ({ ok: true }));

    const emptyPreflight = await emptyApp.inject({
      method: "OPTIONS",
      url: "/api/write",
      headers: {
        host: "127.0.0.1:4317",
        origin: "https://localhost",
        "access-control-request-method": "POST",
      },
    });
    expect(emptyPreflight.statusCode).not.toBe(204);
    expect(emptyPreflight.headers["access-control-allow-origin"]).toBeUndefined();

    const emptyGet = await emptyApp.inject({
      method: "GET",
      url: "/api/ping",
      headers: { host: "127.0.0.1:4317", origin: "https://localhost" },
    });
    expect(emptyGet.headers["access-control-allow-origin"]).toBeUndefined();

    const emptyPost = await emptyApp.inject({
      method: "POST",
      url: "/api/write",
      headers: { host: "127.0.0.1:4317", origin: "https://localhost" },
    });
    expect(emptyPost.statusCode).toBe(403);
    expect(emptyPost.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
