import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { buildApp, type BuiltApp } from "./app.js";
import {
  DEVICE_COOKIE_NAME,
  DEVICE_REVOKED_CLOSE_CODE,
  assertBindAllowed,
} from "./runtime/mobile-auth.js";
import type { PushSender } from "./runtime/notification-router.js";

interface TestContext {
  built: BuiltApp;
  repos: Repositories;
  baseUrl: string;
  wsUrl: string;
  port: number;
  home: string;
  staticDir: string;
}

interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

function createStaticDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-mobile-static-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Noodlecup Mobile</title>");
  writeFileSync(
    join(dir, "manifest.webmanifest"),
    JSON.stringify({ name: "Noodlecup", start_url: "/" }),
  );
  writeFileSync(join(dir, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('mobile-bundle');");
  return dir;
}

async function withTestApp(
  opts: {
    requireAuthLocal?: boolean;
    sendPush?: PushSender;
  },
  fn: (ctx: TestContext) => Promise<void>,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "nc-mobile-home-"));
  const staticDir = createStaticDir();
  const db = openDb(join(home, "noodlecup.db"));
  const repos = createRepositories(db);
  const built = await buildApp({
    repos,
    noodlecupHome: home,
    staticDir,
    ...(opts.sendPush ? { sendPush: opts.sendPush } : {}),
    ...(opts.requireAuthLocal !== undefined
      ? { mobileAuth: { requireAuthLocal: opts.requireAuthLocal } }
      : {}),
  });
  let started = false;
  try {
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    started = true;
    const addr = built.app.server.address();
    if (!addr || typeof addr !== "object") {
      throw new Error("expected bound TCP server address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
    await fn({ built, repos, baseUrl, wsUrl, port: addr.port, home, staticDir });
  } finally {
    if (started) {
      await built.close();
    } else {
      await built.close().catch(() => {});
    }
    db.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(staticDir, { recursive: true, force: true });
  }
}

async function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] ??= "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, headers: res.headers, text, json };
}

function getSetCookieHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function extractPairingCode(qrUrl: string): string {
  const hashIdx = qrUrl.indexOf("#code=");
  if (hashIdx < 0) throw new Error(`missing #code= fragment in qrUrl: ${qrUrl}`);
  return qrUrl.slice(hashIdx + "#code=".length);
}

async function createPairingAndPairDevice(
  ctx: TestContext,
  deviceName: string,
  extraPairHeaders: Record<string, string> = {},
): Promise<{
  pairingId: string;
  qrUrl: string;
  pin: string;
  code: string;
  deviceId: string;
  token: string;
  setCookies: string[];
}> {
  const createRes = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pairing", {
    body: { baseUrl: ctx.baseUrl },
  });
  expect(createRes.status).toBe(200);
  const code = extractPairingCode(createRes.json.qrUrl);

  const pairRes = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
    headers: { "x-forwarded-for": "100.64.0.9", ...extraPairHeaders },
    body: { code, deviceName },
  });
  expect(pairRes.status).toBe(200);

  return {
    pairingId: createRes.json.pairingId,
    qrUrl: createRes.json.qrUrl,
    pin: createRes.json.pin,
    code,
    deviceId: pairRes.json.deviceId,
    token: pairRes.json.token,
    setCookies: getSetCookieHeaders(pairRes.headers),
  };
}

function openWs(
  url: string,
  headers: Record<string, string> = {},
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const cleanup = () => {
      ws.off("open", onOpen);
      ws.off("error", onError);
      ws.off("unexpected-response", onUnexpected);
    };
    const onOpen = () => {
      cleanup();
      resolve(ws);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onUnexpected = (_req: unknown, res: { statusCode?: number; resume: () => void }) => {
      cleanup();
      ws.on("error", () => {});
      res.resume();
      ws.terminate();
      reject(new Error(`unexpected-response:${res.statusCode ?? 0}`));
    };
    ws.once("open", onOpen);
    ws.once("error", onError);
    ws.once("unexpected-response", onUnexpected);
  });
}

function expectWsRejected(
  url: string,
  headers: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timed out waiting for WS rejection"));
    }, 5_000);
    const done = (fn: () => void) => {
      clearTimeout(timer);
      fn();
    };
    const onError = (err: Error) => {
      clearTimeout(timer);
      reject(err);
    };
    ws.once("open", () => {
      ws.off("error", onError);
      ws.close();
      done(() => reject(new Error("expected WS upgrade to be rejected, but it opened")));
    });
    ws.once("unexpected-response", (_req, res) => {
      const code = res.statusCode ?? 0;
      ws.off("error", onError);
      ws.on("error", () => {});
      res.resume();
      ws.terminate();
      done(() => resolve(code));
    });
    ws.once("error", onError);
  });
}

function waitForWsClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timed out waiting for WS close"));
    }, 5_000);
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString("utf8") });
    });
  });
}

function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error("timed out waiting for WS message"));
    }, 5_000);
    const onMessage = (raw: WebSocket.RawData) => {
      let parsed: any;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!predicate(parsed)) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      resolve(parsed);
    };
    ws.on("message", onMessage);
  });
}

async function closeWs(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      ws.terminate();
      resolve();
    }, 2_000);
    ws.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      ws.close();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

describe("mobile connect v2 end-to-end", () => {
  it("enforces remote request guard and resists Tailscale/forwarding header spoofing", async () => {
    await withTestApp({}, async (ctx) => {
      const localRes = await requestJson(ctx.baseUrl, "GET", "/api/threads");
      expect(localRes.status).toBe(200);

      const tailscaleSpoof = await requestJson(ctx.baseUrl, "GET", "/api/threads", {
        headers: { "tailscale-user-login": "alice@example.com" },
      });
      expect(tailscaleSpoof.status).toBe(401);

      const xffSpoof = await requestJson(ctx.baseUrl, "GET", "/api/threads", {
        headers: { "x-forwarded-for": "127.0.0.1" },
      });
      expect(xffSpoof.status).toBe(401);
    });

    await withTestApp({ requireAuthLocal: true }, async (ctx) => {
      const loopbackRes = await requestJson(ctx.baseUrl, "GET", "/api/threads");
      expect(loopbackRes.status).toBe(401);
    });
  });

  it("locks desktop/admin endpoints for remote callers and paired device tokens on loopback", async () => {
    await withTestApp({}, async (ctx) => {
      const paired = await createPairingAndPairDevice(ctx, "Pixel 9");
      const adminRequests: Array<{ method: string; path: string; body?: unknown }> = [
        { method: "POST", path: "/api/mobile/pairing", body: { baseUrl: ctx.baseUrl } },
        { method: "GET", path: "/api/mobile/devices" },
        { method: "DELETE", path: `/api/mobile/devices/${paired.deviceId}` },
        { method: "GET", path: "/api/mobile/network-info" },
      ];

      for (const req of adminRequests) {
        const remoteRes = await requestJson(ctx.baseUrl, req.method, req.path, {
          headers: {
            "x-forwarded-for": "100.64.0.9",
            authorization: `Bearer ${paired.token}`,
          },
          ...(req.body !== undefined ? { body: req.body } : {}),
        });
        expect(remoteRes.status, `remote ${req.method} ${req.path}`).toBe(403);

        const loopbackDeviceRes = await requestJson(ctx.baseUrl, req.method, req.path, {
          headers: {
            authorization: `Bearer ${paired.token}`,
          },
          ...(req.body !== undefined ? { body: req.body } : {}),
        });
        expect(loopbackDeviceRes.status, `loopback device ${req.method} ${req.path}`).toBe(403);
      }
    });
  });

  it("pairs via QR code and 6-digit PIN once, sets hardened cookies, omits token hashes, and rate limits", async () => {
    await withTestApp({}, async (ctx) => {
      const qrPairing = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pairing", {
        body: { baseUrl: ctx.baseUrl },
      });
      expect(qrPairing.status).toBe(200);
      expect(qrPairing.json.qrUrl).toContain("/pair#code=");
      expect(qrPairing.json.pin).toMatch(/^\d{6}$/);

      const qrCode = extractPairingCode(qrPairing.json.qrUrl);
      const qrExchange = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
        headers: {
          "x-forwarded-for": "100.64.0.10",
          "x-forwarded-proto": "https",
        },
        body: { code: qrCode, deviceName: "Phone QR" },
      });
      expect(qrExchange.status).toBe(200);
      expect(qrExchange.json).toMatchObject({
        deviceId: expect.any(String),
        deviceName: "Phone QR",
        token: expect.any(String),
      });

      const cookies = getSetCookieHeaders(qrExchange.headers);
      const deviceCookie = cookies.find((c) => c.startsWith(`${DEVICE_COOKIE_NAME}=`));
      expect(deviceCookie).toBeTruthy();
      expect(deviceCookie).toContain("HttpOnly");
      expect(deviceCookie).toContain("SameSite=Lax");
      expect(deviceCookie).toContain("; Secure");

      const qrReuse = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
        headers: { "x-forwarded-for": "100.64.0.10" },
        body: { code: qrCode, deviceName: "Phone QR Replay" },
      });
      expect(qrReuse.status).toBe(401);

      const pinPairing = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pairing", {
        body: { baseUrl: ctx.baseUrl },
      });
      expect(pinPairing.status).toBe(200);
      expect(pinPairing.json.pin).toMatch(/^\d{6}$/);

      const pinExchange = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
        headers: { "x-forwarded-for": "100.64.0.11" },
        body: { pin: pinPairing.json.pin, deviceName: "Phone PIN" },
      });
      expect(pinExchange.status).toBe(200);
      expect(pinExchange.json).toMatchObject({
        deviceId: expect.any(String),
        deviceName: "Phone PIN",
        token: expect.any(String),
      });

      const pinReuse = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
        headers: { "x-forwarded-for": "100.64.0.11" },
        body: { pin: pinPairing.json.pin, deviceName: "Phone PIN Replay" },
      });
      expect(pinReuse.status).toBe(401);

      const devicesRes = await requestJson(ctx.baseUrl, "GET", "/api/mobile/devices");
      expect(devicesRes.status).toBe(200);
      expect(Array.isArray(devicesRes.json)).toBe(true);
      expect(devicesRes.json.length).toBe(2);
      expect(devicesRes.text).not.toContain("tokenHash");
      expect(devicesRes.text).not.toContain("token_hash");
    });

    await withTestApp({}, async (ctx) => {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await requestJson(ctx.baseUrl, "POST", "/api/mobile/pair", {
          headers: { "x-forwarded-for": "100.64.0.99" },
          body: { code: `invalid-code-${i}`, deviceName: "Attacker" },
        });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
      expect(statuses[5]).toBe(429);
    });
  });

  it("enforces WS Origin check, remote auth, single-use ws-ticket, cookie, and Bearer auth", async () => {
    await withTestApp({}, async (ctx) => {
      const evilOriginStatus = await expectWsRejected(ctx.wsUrl, {
        origin: "https://evil.example",
      });
      expect(evilOriginStatus).toBe(403);

      // Native Capacitor WebView origins are auto-allowed when Mobile Connect
      // is enabled (default) — no NOODLECUP_ALLOWED_ORIGINS env var needed.
      const nativeMobileWs = await openWs(ctx.wsUrl, { origin: "https://localhost" });
      await closeWs(nativeMobileWs);
      const capacitorWs = await openWs(ctx.wsUrl, { origin: "capacitor://localhost" });
      await closeWs(capacitorWs);

      const unauthRemoteStatus = await expectWsRejected(ctx.wsUrl, {
        "x-forwarded-for": "100.64.0.9",
      });
      expect(unauthRemoteStatus).toBe(401);

      const paired = await createPairingAndPairDevice(ctx, "Tablet");
      const cookieHeader = `${DEVICE_COOKIE_NAME}=${encodeURIComponent(paired.token)}`;

      const bearerApiRes = await requestJson(ctx.baseUrl, "GET", "/api/threads", {
        headers: {
          "x-forwarded-for": "100.64.0.9",
          authorization: `Bearer ${paired.token}`,
        },
      });
      expect(bearerApiRes.status).toBe(200);

      const cookieApiRes = await requestJson(ctx.baseUrl, "GET", "/api/threads", {
        headers: {
          "x-forwarded-for": "100.64.0.9",
          cookie: cookieHeader,
        },
      });
      expect(cookieApiRes.status).toBe(200);

      const wsBearer = await openWs(ctx.wsUrl, {
        "x-forwarded-for": "100.64.0.9",
        authorization: `Bearer ${paired.token}`,
      });
      await closeWs(wsBearer);

      const wsCookie = await openWs(ctx.wsUrl, {
        "x-forwarded-for": "100.64.0.9",
        cookie: cookieHeader,
      });
      await closeWs(wsCookie);

      const ticketRes = await requestJson(ctx.baseUrl, "POST", "/api/mobile/ws-ticket", {
        headers: {
          "x-forwarded-for": "100.64.0.9",
          authorization: `Bearer ${paired.token}`,
        },
      });
      expect(ticketRes.status).toBe(200);
      expect(typeof ticketRes.json.ticket).toBe("string");

      const ticketUrl = `${ctx.wsUrl}?ticket=${encodeURIComponent(ticketRes.json.ticket)}`;
      const wsTicketFirst = await openWs(ticketUrl, {
        "x-forwarded-for": "100.64.0.9",
      });
      await closeWs(wsTicketFirst);

      const wsTicketReuseStatus = await expectWsRejected(ticketUrl, {
        "x-forwarded-for": "100.64.0.9",
      });
      expect(wsTicketReuseStatus).toBe(401);
    });
  });

  it("closes active WS with 4001, deletes push subscription, and rejects token on device revocation", async () => {
    await withTestApp({}, async (ctx) => {
      const paired = await createPairingAndPairDevice(ctx, "Revoke Me");
      const ws = await openWs(ctx.wsUrl, {
        "x-forwarded-for": "100.64.0.9",
        authorization: `Bearer ${paired.token}`,
      });
      const closePromise = waitForWsClose(ws);

      const subRes = await requestJson(ctx.baseUrl, "POST", "/api/mobile/push/subscribe", {
        headers: {
          "x-forwarded-for": "100.64.0.9",
          authorization: `Bearer ${paired.token}`,
        },
        body: {
          endpoint: "https://fcm.googleapis.com/fcm/send/revoke-test",
          keys: { p256dh: "p256dh-revoke", auth: "auth-revoke" },
          platform: "android",
        },
      });
      expect(subRes.status).toBe(200);
      expect(ctx.repos.pushSubscriptions.listByDevice(paired.deviceId)).toHaveLength(1);

      const revokeRes = await requestJson(
        ctx.baseUrl,
        "DELETE",
        `/api/mobile/devices/${paired.deviceId}`,
      );
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.json.revoked).toBe(true);
      expect(revokeRes.json.closedSockets).toBe(1);
      expect(revokeRes.json.deletedSubscriptions).toBe(1);

      const closed = await closePromise;
      expect(closed.code).toBe(DEVICE_REVOKED_CLOSE_CODE);
      expect(ctx.repos.pushSubscriptions.listByDevice(paired.deviceId)).toHaveLength(0);
      expect(ctx.repos.pushSubscriptions.listAll()).toHaveLength(0);

      const afterRevoke = await requestJson(ctx.baseUrl, "GET", "/api/threads", {
        headers: {
          "x-forwarded-for": "100.64.0.9",
          authorization: `Bearer ${paired.token}`,
        },
      });
      expect(afterRevoke.status).toBe(401);
    });
  });

  it("broadcasts thread_read, skips silent dismiss on Apple APNs, and prunes 410 push subscriptions", async () => {
    const pushCalls: Array<{ endpoint: string; payload: any }> = [];
    let failWith410 = false;
    const sendPush: PushSender = async (sub, payload) => {
      if (failWith410) {
        const err = new Error("Subscription expired") as Error & { statusCode: number };
        err.statusCode = 410;
        throw err;
      }
      pushCalls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    };

    await withTestApp({ sendPush }, async (ctx) => {
      const profile = ctx.repos.profiles.create({
        harnessId: "mock",
        name: "Default",
        authMethod: "oauth_cli",
      });
      const thread = ctx.repos.threads.create({
        profileId: profile.id,
        title: "Cross-device sync thread",
      });

      const deviceA = await createPairingAndPairDevice(ctx, "Android Phone");
      const deviceB = await createPairingAndPairDevice(ctx, "iPhone Safari");

      const androidEndpoint = "https://fcm.googleapis.com/fcm/send/device-a";
      const appleEndpoint = "https://web.push.apple.com/abc";

      const subA = await requestJson(ctx.baseUrl, "POST", "/api/mobile/push/subscribe", {
        headers: { authorization: `Bearer ${deviceA.token}` },
        body: {
          endpoint: androidEndpoint,
          keys: { p256dh: "p256dh-a", auth: "auth-a" },
          platform: "android",
        },
      });
      expect(subA.status).toBe(200);

      const subB = await requestJson(ctx.baseUrl, "POST", "/api/mobile/push/subscribe", {
        headers: { authorization: `Bearer ${deviceB.token}` },
        body: {
          endpoint: appleEndpoint,
          keys: { p256dh: "p256dh-b", auth: "auth-b" },
          platform: "ios",
        },
      });
      expect(subB.status).toBe(200);

      const desktopWs = await openWs(ctx.wsUrl);
      try {
        const readEventPromise = waitForWsMessage(
          desktopWs,
          (msg) => msg?.type === "thread_read" && msg?.threadId === thread.id,
        );

        const readRes = await requestJson(
          ctx.baseUrl,
          "POST",
          `/api/threads/${thread.id}/read`,
          { body: {} },
        );
        expect(readRes.status).toBe(200);

        const readEvent = await readEventPromise;
        expect(readEvent).toMatchObject({
          type: "thread_read",
          threadId: thread.id,
          readAt: readRes.json.readAt,
        });

        expect(pushCalls).toEqual([
          {
            endpoint: androidEndpoint,
            payload: {
              action: "dismiss",
              tag: `noodlecup-thread-${thread.id}`,
            },
          },
        ]);
      } finally {
        await closeWs(desktopWs);
      }

      expect(ctx.repos.pushSubscriptions.listAll()).toHaveLength(2);
      failWith410 = true;

      const testPushRes = await requestJson(ctx.baseUrl, "POST", "/api/notifications/test", {
        body: { channel: "mobile" },
      });
      expect(testPushRes.status).toBe(200);
      expect(testPushRes.json.pruned).toBe(2);
      expect(ctx.repos.pushSubscriptions.listAll()).toHaveLength(0);
    });
  });

  it("serves PWA static assets with expected cache headers and protects JSON API 404s", async () => {
    await withTestApp({}, async (ctx) => {
      const manifest = await requestJson(ctx.baseUrl, "GET", "/manifest.webmanifest");
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toContain("application/manifest+json");

      const sw = await requestJson(ctx.baseUrl, "GET", "/sw.js");
      expect(sw.status).toBe(200);
      expect(sw.headers.get("cache-control")).toBe("no-cache");

      const asset = await requestJson(ctx.baseUrl, "GET", "/assets/app.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toContain("immutable");

      const pairFallback = await requestJson(ctx.baseUrl, "GET", "/pair");
      expect(pairFallback.status).toBe(200);
      expect(pairFallback.headers.get("content-type")).toContain("text/html");
      expect(pairFallback.headers.get("cache-control")).toBe("no-cache");
      expect(pairFallback.text).toContain("Noodlecup Mobile");

      const localApi404 = await requestJson(ctx.baseUrl, "GET", "/api/does-not-exist");
      expect(localApi404.status).toBe(404);
      expect(localApi404.headers.get("content-type")).toContain("application/json");
      expect(localApi404.json).toMatchObject({ statusCode: 404 });
      expect(localApi404.text).not.toContain("Noodlecup Mobile");

      const remoteApi404 = await requestJson(ctx.baseUrl, "GET", "/api/does-not-exist", {
        headers: { "x-forwarded-for": "100.64.0.9" },
      });
      expect(remoteApi404.status).toBe(401);
      expect(remoteApi404.headers.get("content-type")).toContain("application/json");
    });
  });

  it("refuses binding to 0.0.0.0 when mobile auth is disabled", () => {
    expect(() => assertBindAllowed("0.0.0.0", false)).toThrow();
  });
});
