/**
 * Fastify auth hook and HTTP route registration for Mobile Connect v2.
 *
 * Designed so `app.ts` only needs one hook call and one route-registration
 * call in Wave 3 integration.
 */

import type { networkInterfaces } from "node:os";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Repositories } from "@noodlecup/db";
import {
  NotificationActivityInputSchema,
  NotificationTestInputSchema,
  PairExchangeInputSchema,
  PairingTokenCreateInputSchema,
  PatchNotificationSettingsInputSchema,
  PatchThreadNotificationsInputSchema,
  PushSubscriptionInputSchema,
  PushUnsubscribeInputSchema,
  type PairedDevice,
} from "@noodlecup/domain";
import { z } from "zod";
import { auditLog } from "../security/audit.js";
import {
  buildClearDeviceCookieHeader,
  buildDeviceCookieHeader,
  isHttpsRequest,
  isPublicMobilePath,
  resolveClientIp,
  type MobileAuthService,
  type MobileRequestLike,
} from "./mobile-auth.js";
import { discoverNetworkInfo, type NetworkExecFn } from "./network-info.js";
import type { NotificationRouter } from "./notification-router.js";

declare module "fastify" {
  interface FastifyRequest {
    mobileDevice?: PairedDevice | null;
  }
}

const ThreadReadBodySchema = z.object({
  readAt: z.number().finite().nonnegative().optional(),
});

const PUBLIC_NON_MOBILE_API_PATHS = new Set(["/api/health", "/api/waitlist"]);

const errBody = (statusCode: number, error: string) => ({ statusCode, error });

function extractPathname(req: FastifyRequest): string {
  const rawUrl = req.raw.url ?? req.url ?? "/";
  const q = rawUrl.indexOf("?");
  return q >= 0 ? rawUrl.slice(0, q) : rawUrl;
}

function toMobileRequest(req: FastifyRequest): MobileRequestLike {
  return {
    headers: req.headers,
    socketRemoteAddress: req.raw.socket?.remoteAddress ?? req.socket?.remoteAddress ?? null,
  };
}

function isRequestHttps(req: FastifyRequest): boolean {
  const encrypted = Boolean((req.raw.socket as { encrypted?: boolean } | undefined)?.encrypted);
  return isHttpsRequest(req.headers, encrypted);
}

/**
 * Fastify `preHandler` / `onRequest` hook enforcing device authentication on
 * `/api/*` when requests are remote or `NOODLECUP_REQUIRE_AUTH_LOCAL=1`.
 */
export function createMobileAuthHook(mobileAuth: MobileAuthService) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (req.method.toUpperCase() === "OPTIONS") return;
    const pathname = extractPathname(req);
    if (pathname !== "/api" && !pathname.startsWith("/api/")) return;

    // Populate `req.mobileDevice` even on local requests so device-scoped routes
    // (`/api/mobile/unpair`, `/api/mobile/push/subscribe`) know the caller.
    req.mobileDevice = mobileAuth.authenticateHeaders(req.headers);

    if (!mobileAuth.enabled) return;
    if (isPublicMobilePath(pathname) || PUBLIC_NON_MOBILE_API_PATHS.has(pathname)) return;

    const needsAuth = mobileAuth.isRemote(toMobileRequest(req)) || mobileAuth.requireAuthLocal;
    if (needsAuth && !req.mobileDevice) {
      return reply.code(401).send(errBody(401, "unauthorized"));
    }
  };
}

export interface MobileRoutesDeps {
  repos: Repositories;
  mobileAuth: MobileAuthService;
  notificationRouter: NotificationRouter;
  getPort: () => number;
  exec?: NetworkExecFn;
  interfaces?: () => ReturnType<typeof networkInterfaces>;
}

export function registerMobileRoutes(app: FastifyInstance, deps: MobileRoutesDeps): void {
  const { repos, mobileAuth, notificationRouter } = deps;

  const requireDesktop = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!mobileAuth.isDesktopAllowed(toMobileRequest(req))) {
      void reply.code(403).send(errBody(403, "desktop loopback required"));
      return false;
    }
    return true;
  };

  // ---- Desktop/admin-only routes ----

  app.post("/api/mobile/pairing", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    const parsed = PairingTokenCreateInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid pairing request"));
    }
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim() : "";
    const fallbackOrigin = hostHeader
      ? `${isRequestHttps(req) ? "https" : "http"}://${hostHeader}`
      : `http://127.0.0.1:${deps.getPort()}`;
    const baseUrl = parsed.data.baseUrl ?? fallbackOrigin;

    try {
      const created = mobileAuth.createPairing(baseUrl);
      auditLog(repos, req, "mobile.pairing.create", { type: "mobile_pairing", id: created.pairingId }, "ok", {
        expiresAt: created.expiresAt,
      });
      return created;
    } catch (err) {
      return reply.code(400).send(errBody(400, err instanceof Error ? err.message : "invalid baseUrl"));
    }
  });

  app.get("/api/mobile/devices", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    return repos.pairedDevices.list();
  });

  app.delete("/api/mobile/devices/:id", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    const { id } = req.params as { id: string };
    const existing = repos.pairedDevices.getById(id);
    if (!existing) {
      return reply.code(404).send(errBody(404, "device not found"));
    }
    const outcome = mobileAuth.revokeDevice(id);
    auditLog(repos, req, "mobile.device.revoke", { type: "paired_device", id }, "ok", {
      closedSockets: outcome.closedSockets,
      deletedSubscriptions: outcome.deletedSubscriptions,
    });
    return { ok: true, id, ...outcome };
  });

  app.get("/api/mobile/network-info", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    return discoverNetworkInfo({
      port: deps.getPort(),
      repos,
      ...(deps.exec ? { exec: deps.exec } : {}),
      ...(deps.interfaces ? { interfaces: deps.interfaces } : {}),
    });
  });

  // ---- Public + rate-limited pairing exchange ----

  app.post("/api/mobile/pair", async (req, reply) => {
    const parsed = PairExchangeInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid pairing payload"));
    }
    const clientIp = resolveClientIp(toMobileRequest(req), mobileAuth.trustProxy);
    const outcome = mobileAuth.exchangePairing(parsed.data, clientIp);
    if (!outcome.ok) {
      if (outcome.retryAfterSec !== undefined) {
        reply.header("Retry-After", String(outcome.retryAfterSec));
      }
      auditLog(repos, req, "mobile.pair.exchange", { type: "mobile_pairing" }, "error", {
        statusCode: outcome.statusCode,
      });
      return reply.code(outcome.statusCode).send(errBody(outcome.statusCode, outcome.error));
    }
    reply.header("Set-Cookie", buildDeviceCookieHeader(outcome.result.token, isRequestHttps(req)));
    auditLog(
      repos,
      req,
      "mobile.pair.exchange",
      { type: "paired_device", id: outcome.result.deviceId },
      "ok",
      { deviceName: outcome.result.deviceName },
    );
    return outcome.result;
  });

  // ---- Authenticated routes (desktop loopback OR valid device token) ----

  app.post("/api/mobile/ws-ticket", async (req, reply) => {
    const device = req.mobileDevice ?? mobileAuth.authenticateHeaders(req.headers);
    if (
      mobileAuth.enabled &&
      (mobileAuth.isRemote(toMobileRequest(req)) || mobileAuth.requireAuthLocal) &&
      !device
    ) {
      return reply.code(401).send(errBody(401, "unauthorized"));
    }
    return mobileAuth.ticketStore.issue(device?.id ?? null, device?.actorId ?? "local-user");
  });

  app.post("/api/mobile/unpair", async (req, reply) => {
    const device = req.mobileDevice ?? mobileAuth.authenticateHeaders(req.headers);
    let revoked = false;
    if (device) {
      revoked = mobileAuth.revokeDevice(device.id).revoked;
      auditLog(repos, req, "mobile.device.unpair", { type: "paired_device", id: device.id }, "ok", {});
    }
    reply.header("Set-Cookie", buildClearDeviceCookieHeader(isRequestHttps(req)));
    return { ok: true, revoked };
  });

  app.get("/api/notifications/settings", async () => {
    return repos.notificationSettings.get();
  });

  app.patch("/api/notifications/settings", async (req, reply) => {
    const parsed = PatchNotificationSettingsInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid settings payload"));
    }
    return repos.notificationSettings.patch(parsed.data);
  });

  app.patch("/api/threads/:id/notifications", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = PatchThreadNotificationsInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid notification level"));
    }
    const updated = repos.threads.patch(id, { notificationLevel: parsed.data.level });
    if (!updated) {
      return reply.code(404).send(errBody(404, "thread not found"));
    }
    return updated;
  });

  app.post("/api/threads/:id/read", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ThreadReadBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid read payload"));
    }
    const result = await notificationRouter.markThreadRead(id, parsed.data.readAt);
    if (!result) {
      return reply.code(404).send(errBody(404, "thread not found"));
    }
    return {
      ok: true,
      threadId: id,
      readAt: result.readAt,
      dismissed: result.dismissed,
      pruned: result.pruned,
      failed: result.failed,
    };
  });

  app.post("/api/notifications/activity", async (req, reply) => {
    const parsed = NotificationActivityInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid activity payload"));
    }
    const device = req.mobileDevice ?? mobileAuth.authenticateHeaders(req.headers);
    notificationRouter.recordActivity(parsed.data.channel, device?.id);
    return { ok: true };
  });

  app.post("/api/notifications/test", async (req, reply) => {
    const parsed = NotificationTestInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid test payload"));
    }
    const result = await notificationRouter.sendTest(parsed.data.channel);
    return { ok: true, ...result };
  });

  app.get("/api/mobile/push/public-key", async () => {
    return { publicKey: await notificationRouter.getPublicKey() };
  });

  app.post("/api/mobile/push/subscribe", async (req, reply) => {
    const parsed = PushSubscriptionInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid push subscription"));
    }
    const device = req.mobileDevice ?? mobileAuth.authenticateHeaders(req.headers);
    if (!device) {
      return reply
        .code(400)
        .send(errBody(400, "push subscriptions require a paired device token"));
    }
    const subscription = repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      platform: parsed.data.platform ?? null,
    });
    return { ok: true, subscription };
  });

  app.delete("/api/mobile/push/subscribe", async (req, reply) => {
    const parsed = PushUnsubscribeInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(errBody(400, parsed.error.issues[0]?.message ?? "invalid unsubscribe payload"));
    }
    const device = req.mobileDevice ?? mobileAuth.authenticateHeaders(req.headers);
    if (device) {
      const owned = repos.pushSubscriptions
        .listByDevice(device.id)
        .some((sub) => sub.endpoint === parsed.data.endpoint);
      if (!owned) return { ok: true, deleted: false };
      return {
        ok: true,
        deleted: repos.pushSubscriptions.deleteByEndpoint(parsed.data.endpoint),
      };
    }
    if (!mobileAuth.isDesktopAllowed(toMobileRequest(req))) {
      return reply.code(403).send(errBody(403, "desktop loopback or owning device required"));
    }
    return {
      ok: true,
      deleted: repos.pushSubscriptions.deleteByEndpoint(parsed.data.endpoint),
    };
  });
}
