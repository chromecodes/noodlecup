import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { createRepositories, openDb } from "@noodlecup/db";
import {
  DEVICE_COOKIE_NAME,
  DEVICE_REVOKED_CLOSE_CODE,
  PAIRING_TTL_MS,
  PAIR_LOCKOUT_MAX_FAILURES,
  PAIR_LOCKOUT_WINDOW_MS,
  WS_TICKET_TTL_MS,
  MobileAuthService,
  PairFailureGuard,
  WsTicketStore,
  assertBindAllowed,
  buildClearDeviceCookieHeader,
  buildDeviceCookieHeader,
  extractDeviceToken,
  extractWsTicket,
  isHttpsRequest,
  isPublicMobilePath,
  isRemoteRequest,
  sha256Hex,
} from "./mobile-auth.js";
import { createMobileAuthHook, registerMobileRoutes } from "./mobile-routes.js";
import { NotificationRouter } from "./notification-router.js";
import type { SecretStore } from "../secrets/store.js";
import { SlidingWindowRateLimiter } from "../security/http-guards.js";

function createTestRepos() {
  const db = openDb(":memory:");
  return createRepositories(db);
}

function createMemorySecretStore(): SecretStore {
  const map = new Map<string, string>();
  return {
    backend: () => "encrypted-file",
    get: async (ref) => map.get(ref) ?? null,
    set: async (ref, value) => {
      map.set(ref, value);
    },
    delete: async (ref) => {
      map.delete(ref);
    },
  };
}

describe("mobile-auth helpers", () => {
  it("enforces assertBindAllowed for non-loopback hosts", () => {
    expect(() => assertBindAllowed("127.0.0.1", false)).not.toThrow();
    expect(() => assertBindAllowed("localhost", false)).not.toThrow();
    expect(() => assertBindAllowed("::1", false)).not.toThrow();
    expect(() => assertBindAllowed("0.0.0.0", true)).not.toThrow();
    expect(() => assertBindAllowed("0.0.0.0", false)).toThrow(/NOODLECUP_MOBILE_AUTH/);
    expect(() => assertBindAllowed("192.168.1.10", false)).toThrow(/NOODLECUP_MOBILE_AUTH/);
  });

  it("detects HTTPS via socket encryption, x-forwarded-proto, and Forwarded", () => {
    expect(isHttpsRequest({}, true)).toBe(true);
    expect(isHttpsRequest({}, false)).toBe(false);
    expect(isHttpsRequest({ "x-forwarded-proto": "https" })).toBe(true);
    expect(isHttpsRequest({ "x-forwarded-proto": "https, http" })).toBe(true);
    expect(isHttpsRequest({ "x-forwarded-proto": "http" })).toBe(false);
    expect(isHttpsRequest({ forwarded: 'for=100.64.0.1;proto=https;host=box.ts.net' })).toBe(true);
    expect(isHttpsRequest({ forwarded: 'for=100.64.0.1;proto="https"' })).toBe(true);
    expect(isHttpsRequest({ forwarded: "for=100.64.0.1;proto=http" })).toBe(false);
  });

  it("prevents proxy/Tailscale header spoofing in isRemoteRequest", () => {
    const prevServe = process.env.NOODLECUP_TAILSCALE_SERVE;
    delete process.env.NOODLECUP_TAILSCALE_SERVE;
    try {
      // Pure loopback and Fastify inject (undefined socket) stay local.
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: "127.0.0.1" })).toBe(false);
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: "::1" })).toBe(false);
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: "::ffff:127.0.0.1" })).toBe(false);
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: undefined })).toBe(false);
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: null })).toBe(false);

      // Non-loopback sockets are always remote, even with spoofed X-Forwarded-For + trustProxy.
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: "192.168.1.50" })).toBe(true);
      expect(
        isRemoteRequest(
          { headers: { "x-forwarded-for": "127.0.0.1" }, socketRemoteAddress: "192.168.1.50" },
          { trustProxy: true },
        ),
      ).toBe(true);

      // Default trustProxy=false treats ANY forwarding/Tailscale header as remote.
      expect(
        isRemoteRequest({ headers: { "tailscale-user-login": "alice@example.com" }, socketRemoteAddress: "127.0.0.1" }),
      ).toBe(true);
      expect(
        isRemoteRequest({ headers: { "x-forwarded-for": "127.0.0.1" }, socketRemoteAddress: "127.0.0.1" }),
      ).toBe(true);
      expect(
        isRemoteRequest({ headers: { "x-real-ip": "127.0.0.1" }, socketRemoteAddress: "127.0.0.1" }),
      ).toBe(true);
      expect(
        isRemoteRequest({ headers: { forwarded: "for=127.0.0.1" }, socketRemoteAddress: "127.0.0.1" }),
      ).toBe(true);
      expect(
        isRemoteRequest({ headers: { "x-forwarded-for": "100.64.0.9" }, socketRemoteAddress: undefined }),
      ).toBe(true);

      // trustProxy=true inspects rightmost proxy-appended X-Forwarded-For IP (anti-spoof); Tailscale headers remain remote.
      expect(
        isRemoteRequest(
          { headers: { "x-forwarded-for": "127.0.0.1, 100.64.0.9" }, socketRemoteAddress: "127.0.0.1" },
          { trustProxy: true },
        ),
      ).toBe(true);
      expect(
        isRemoteRequest(
          { headers: { "x-forwarded-for": "100.64.0.9, 127.0.0.1" }, socketRemoteAddress: "127.0.0.1" },
          { trustProxy: true },
        ),
      ).toBe(false);
      expect(
        isRemoteRequest(
          {
            headers: { "x-forwarded-for": "127.0.0.1", "tailscale-user-name": "Alice" },
            socketRemoteAddress: "127.0.0.1",
          },
          { trustProxy: true },
        ),
      ).toBe(true);

      // NOODLECUP_TAILSCALE_SERVE=1 always marks requests remote.
      process.env.NOODLECUP_TAILSCALE_SERVE = "1";
      expect(isRemoteRequest({ headers: {}, socketRemoteAddress: "127.0.0.1" })).toBe(true);
    } finally {
      if (prevServe === undefined) delete process.env.NOODLECUP_TAILSCALE_SERVE;
      else process.env.NOODLECUP_TAILSCALE_SERVE = prevServe;
    }
  });

  it("extracts device tokens, WS tickets, and formats cookies safely", () => {
    expect(extractDeviceToken({ authorization: "Bearer abc.123" })).toBe("abc.123");
    expect(
      extractDeviceToken({ cookie: `other=1; ${DEVICE_COOKIE_NAME}=${encodeURIComponent("tok/xyz==")}; theme=dark` }),
    ).toBe("tok/xyz==");
    expect(extractDeviceToken({ authorization: "Bearer pref", cookie: `${DEVICE_COOKIE_NAME}=fallback` })).toBe("pref");
    expect(extractDeviceToken({})).toBeNull();

    expect(extractWsTicket("/ws?ticket=t-123&afterSeq=5")).toBe("t-123");
    expect(extractWsTicket("/ws?afterSeq=5")).toBeNull();
    expect(extractWsTicket(undefined)).toBeNull();

    expect(isPublicMobilePath("/api/mobile/pair")).toBe(true);
    expect(isPublicMobilePath("/api/mobile/pairing")).toBe(false);
    expect(isPublicMobilePath("/api/threads")).toBe(false);

    const cookie = buildDeviceCookieHeader("tok+1", true);
    expect(cookie).toContain(`${DEVICE_COOKIE_NAME}=tok%2B1`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie).toContain("; Secure");
    expect(buildDeviceCookieHeader("tok", false)).not.toContain("Secure");
    expect(buildClearDeviceCookieHeader(true)).toContain("Max-Age=0");
    expect(buildClearDeviceCookieHeader(true)).toContain("; Secure");
  });
});

describe("WsTicketStore & PairFailureGuard", () => {
  it("issues single-use 30s WS tickets storing only hashes", () => {
    let now = 1_000_000;
    const store = new WsTicketStore({ now: () => now });
    const issued = store.issue("dev-1", "local-user");
    expect(issued.expiresAt).toBe(now + WS_TICKET_TTL_MS);
    expect(store.consume(issued.ticket)).toEqual({ deviceId: "dev-1", actorId: "local-user" });
    // Second use fails.
    expect(store.consume(issued.ticket)).toBeNull();

    const expired = store.issue("dev-1", "local-user");
    now += WS_TICKET_TTL_MS + 1;
    expect(store.consume(expired.ticket)).toBeNull();
  });

  it("locks out after max failures and resets on expiry or success", () => {
    let now = 5_000;
    const guard = new PairFailureGuard({
      maxFailures: PAIR_LOCKOUT_MAX_FAILURES,
      windowMs: PAIR_LOCKOUT_WINDOW_MS,
      lockoutMs: PAIR_LOCKOUT_WINDOW_MS,
      now: () => now,
    });
    for (let i = 0; i < PAIR_LOCKOUT_MAX_FAILURES - 1; i++) {
      expect(guard.recordFailure("10.0.0.2").locked).toBe(false);
    }
    const locked = guard.recordFailure("10.0.0.2");
    expect(locked.locked).toBe(true);
    expect(locked.retryAfterSec).toBeGreaterThan(0);
    expect(guard.checkLocked("10.0.0.2").locked).toBe(true);

    now += PAIR_LOCKOUT_WINDOW_MS + 1;
    expect(guard.checkLocked("10.0.0.2").locked).toBe(false);

    guard.recordFailure("10.0.0.3");
    guard.reset("10.0.0.3");
    expect(guard.checkLocked("10.0.0.3").locked).toBe(false);
  });

  it("clearAll wipes every lockout entry (fresh relay QR clears stale device lockouts)", () => {
    const guard = new PairFailureGuard({ maxFailures: 2, windowMs: 10_000, lockoutMs: 10_000, now: () => 1_000 });
    guard.recordFailure("device-a");
    guard.recordFailure("device-a");
    guard.recordFailure("device-b");
    guard.recordFailure("device-b");
    expect(guard.checkLocked("device-a").locked).toBe(true);
    expect(guard.checkLocked("device-b").locked).toBe(true);
    guard.clearAll();
    expect(guard.checkLocked("device-a").locked).toBe(false);
    expect(guard.checkLocked("device-b").locked).toBe(false);
  });
});

describe("MobileAuthService", () => {
  it("pairs by single-use QR secret or PIN, rejects reuse and expiry, and stores only hashes", () => {
    let now = 100_000;
    const repos = createTestRepos();
    const auth = new MobileAuthService({ repos, now: () => now });

    expect(() => auth.createPairing("ftp://evil.example")).toThrow(/http/);

    const created = auth.createPairing("https://box.tail.ts.net/app/");
    expect(created.qrUrl).toMatch(/^https:\/\/box\.tail\.ts\.net\/pair#code=[A-Za-z0-9_-]{32,}$/);
    expect(created.pin).toMatch(/^\d{6}$/);
    expect(created.expiresAt).toBe(now + PAIRING_TTL_MS);

    const code = created.qrUrl.split("#code=")[1]!;
    const ok = auth.exchangePairing({ code, deviceName: "Pixel 9" }, "100.64.0.1");
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;

    // Single-use: reusing the code or PIN fails.
    expect(auth.exchangePairing({ code, deviceName: "Clone" }, "100.64.0.1")).toMatchObject({
      ok: false,
      statusCode: 401,
    });
    expect(auth.exchangePairing({ pin: created.pin, deviceName: "Clone" }, "100.64.0.1")).toMatchObject({
      ok: false,
      statusCode: 401,
    });

    // Lookup authenticates by token hash; plaintext token is never exposed by list().
    const devices = repos.pairedDevices.list();
    expect(devices).toHaveLength(1);
    expect("tokenHash" in (devices[0] as Record<string, unknown>)).toBe(false);
    expect(auth.authenticateHeaders({ authorization: `Bearer ${ok.result.token}` })?.id).toBe(
      ok.result.deviceId,
    );
    expect(auth.authenticateHeaders({ authorization: `Bearer ${sha256Hex(ok.result.token)}` })).toBeNull();

    // Expiry check.
    const expiring = auth.createPairing("http://127.0.0.1:4317");
    now += PAIRING_TTL_MS + 1;
    expect(auth.exchangePairing({ pin: expiring.pin, deviceName: "Late" }, "100.64.0.2")).toMatchObject({
      ok: false,
      statusCode: 401,
    });
  });

  it("enforces 5/min rate limit and 10-failure lockout across windows", () => {
    let now = 200_000;
    const repos = createTestRepos();
    const rateLimiter = new SlidingWindowRateLimiter();
    const auth = new MobileAuthService({ repos, rateLimiter, now: () => now });

    // Window 1: 5 failures, 6th hits 5/min rate limit.
    for (let i = 0; i < 5; i++) {
      const res = auth.exchangePairing({ code: "bad", deviceName: "Phone" }, "100.64.0.5");
      expect(res).toMatchObject({ ok: false, statusCode: 401 });
    }
    const rateLimited = auth.exchangePairing({ code: "bad", deviceName: "Phone" }, "100.64.0.5");
    expect(rateLimited).toMatchObject({ ok: false, statusCode: 429 });

    // Window 2 (+61s): 5 more failures trigger 10-failure 15-min lockout.
    now += 61_000;
    for (let i = 0; i < 4; i++) {
      const res = auth.exchangePairing({ code: "bad", deviceName: "Phone" }, "100.64.0.5");
      expect(res).toMatchObject({ ok: false, statusCode: 401 });
    }
    const locked = auth.exchangePairing({ code: "bad", deviceName: "Phone" }, "100.64.0.5");
    expect(locked).toMatchObject({ ok: false, statusCode: 429, error: expect.stringMatching(/locked/) });

    // Even after the 60s rate limit resets, lockout still holds.
    now += 61_000;
    expect(auth.exchangePairing({ code: "bad", deviceName: "Phone" }, "100.64.0.5")).toMatchObject({
      ok: false,
      statusCode: 429,
    });
  });

  it("revokes device, deletes push subscriptions, and closes active WS sockets with 4001", () => {
    const repos = createTestRepos();
    const auth = new MobileAuthService({ repos });
    const pairing = auth.createPairing("https://box.ts.net");
    const paired = auth.exchangePairing({ pin: pairing.pin, deviceName: "iPhone" }, "100.64.0.3");
    expect(paired.ok).toBe(true);
    if (!paired.ok) return;

    repos.pushSubscriptions.upsert({
      deviceId: paired.result.deviceId,
      endpoint: "https://web.push.apple.com/sub-1",
      p256dh: "pk",
      auth: "ak",
      platform: "ios",
    });

    const close1 = vi.fn();
    const close2 = vi.fn();
    auth.registerDeviceSocket(paired.result.deviceId, { close: close1 });
    auth.registerDeviceSocket(paired.result.deviceId, { close: close2 });

    const ticket = auth.ticketStore.issue(paired.result.deviceId, "local-user");
    const outcome = auth.revokeDevice(paired.result.deviceId);
    expect(outcome).toEqual({ revoked: true, closedSockets: 2, deletedSubscriptions: 1 });
    expect(close1).toHaveBeenCalledWith(DEVICE_REVOKED_CLOSE_CODE, "device revoked");
    expect(close2).toHaveBeenCalledWith(DEVICE_REVOKED_CLOSE_CODE, "device revoked");
    expect(repos.pushSubscriptions.listByDevice(paired.result.deviceId)).toHaveLength(0);
    expect(auth.authenticateHeaders({ authorization: `Bearer ${paired.result.token}` })).toBeNull();
    expect(
      auth.authenticateWs({
        headers: { "tailscale-user-login": "alice@example.com" },
        url: `/ws?ticket=${encodeURIComponent(ticket.ticket)}`,
      }),
    ).toMatchObject({ ok: false, statusCode: 401 });
  });
});

describe("mobile-routes + createMobileAuthHook", () => {
  it("protects admin and remote routes while supporting full pair/subscribe/unpair flow", async () => {
    const repos = createTestRepos();
    const secretStore = createMemorySecretStore();
    const mobileAuth = new MobileAuthService({ repos, mobileAuthEnabled: true });
    const notificationRouter = new NotificationRouter({
      repos,
      secretStore,
      broadcast: () => {},
      sendPush: async () => {},
    });

    const app = Fastify();
    app.addHook("onRequest", createMobileAuthHook(mobileAuth));
    registerMobileRoutes(app, {
      repos,
      mobileAuth,
      notificationRouter,
      getPort: () => 4317,
      interfaces: () => ({}),
      exec: async () => ({ code: 127, stdout: "", stderr: "spawn tailscale ENOENT" }),
    });
    app.get("/api/ping", async () => ({ ok: true }));
    app.get("/api/health", async () => ({ ok: true }));
    await app.ready();

    try {
      // Remote unauthenticated caller denied on /api/ping, allowed on /api/health.
      const unauthRemote = await app.inject({
        method: "GET",
        url: "/api/ping",
        headers: { "x-forwarded-for": "100.64.0.9" },
      });
      expect(unauthRemote.statusCode).toBe(401);
      const healthRemote = await app.inject({
        method: "GET",
        url: "/api/health",
        headers: { "x-forwarded-for": "100.64.0.9" },
      });
      expect(healthRemote.statusCode).toBe(200);

      // Desktop loopback creates pairing token.
      const createRes = await app.inject({
        method: "POST",
        url: "/api/mobile/pairing",
        payload: { baseUrl: "https://dev.tail.ts.net" },
      });
      expect(createRes.statusCode).toBe(200);
      const { pin } = createRes.json();

      // Remote caller pairs publicly over forwarded HTTPS -> gets Secure cookie.
      const pairRes = await app.inject({
        method: "POST",
        url: "/api/mobile/pair",
        headers: { "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https" },
        payload: { pin, deviceName: "Phone" },
      });
      expect(pairRes.statusCode).toBe(200);
      expect(String(pairRes.headers["set-cookie"])).toContain("Secure");
      const { token, deviceId } = pairRes.json();

      // Paired device can hit /api/ping and push subscribe, but is 403 on admin routes.
      const pingAuthed = await app.inject({
        method: "GET",
        url: "/api/ping",
        headers: { "x-forwarded-for": "100.64.0.9", authorization: `Bearer ${token}` },
      });
      expect(pingAuthed.statusCode).toBe(200);

      const adminDenied = await app.inject({
        method: "GET",
        url: "/api/mobile/devices",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(adminDenied.statusCode).toBe(403);

      // Desktop loopback without a device token gets 400 on push subscribe.
      const desktopSub = await app.inject({
        method: "POST",
        url: "/api/mobile/push/subscribe",
        payload: { endpoint: "https://fcm.googleapis.com/fcm/send/1", keys: { p256dh: "p", auth: "a" } },
      });
      expect(desktopSub.statusCode).toBe(400);

      // Paired device subscribes successfully.
      const deviceSub = await app.inject({
        method: "POST",
        url: "/api/mobile/push/subscribe",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          endpoint: "https://fcm.googleapis.com/fcm/send/1",
          keys: { p256dh: "p", auth: "a" },
          platform: "android",
        },
      });
      expect(deviceSub.statusCode).toBe(200);
      expect(deviceSub.json()).toMatchObject({ ok: true, subscription: { deviceId } });

      // Self-unpair revokes token and clears cookie.
      const unpairRes = await app.inject({
        method: "POST",
        url: "/api/mobile/unpair",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(unpairRes.statusCode).toBe(200);
      expect(unpairRes.json()).toEqual({ ok: true, revoked: true });
      expect(String(unpairRes.headers["set-cookie"])).toContain("Max-Age=0");
      expect(repos.pushSubscriptions.listByDevice(deviceId)).toHaveLength(0);
    } finally {
      notificationRouter.stop();
      await app.close();
    }
  });
});
