/**
 * Desktop-loopback admin routes for the Noodlecup Mobile v2 E2EE relay
 * (blueprint Phase 2): status, config patch, single-use pairing links, and
 * pinned-device listing/revocation. Every route requires the same
 * desktop-loopback guard as Mobile Connect admin (`isDesktopAllowed`):
 * direct loopback callers with no paired-device credential only.
 *
 * Responses never carry private keys, pairing-code hashes, or plaintext
 * pairing codes — the pairing link (secret in `#fragment`) is returned
 * exactly once from `POST /api/relay/pair`.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Repositories } from "@noodlecup/db";
import { DEFAULT_RELAY_URL, assertSecureRelayUrl } from "@noodlecup/relay-protocol";
import { z } from "zod";
import { auditLog } from "../security/audit.js";
import type { MobileAuthService, MobileRequestLike } from "./mobile-auth.js";
import type { RelayBridge } from "./relay-bridge.js";

export interface RelayRoutesDeps {
  bridge: RelayBridge;
  mobileAuth: MobileAuthService;
  /** Optional: enables audit-log entries for pair/revoke actions. */
  repos?: Repositories;
}

const PatchRelayConfigSchema = z.object({
  enabled: z.boolean().optional(),
  relayUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  rotateRoom: z.boolean().optional(),
});

const CreateRelayPairingSchema = z.object({
  label: z.string().trim().max(128).optional(),
});

const errBody = (statusCode: number, error: string) => ({ statusCode, error });

function toMobileRequest(req: FastifyRequest): MobileRequestLike {
  return {
    headers: req.headers,
    socketRemoteAddress: req.raw.socket?.remoteAddress ?? req.socket?.remoteAddress ?? null,
  };
}

export function registerRelayRoutes(app: FastifyInstance, deps: RelayRoutesDeps): void {
  const { bridge, mobileAuth, repos } = deps;

  const requireDesktop = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!mobileAuth.isDesktopAllowed(toMobileRequest(req))) {
      void reply.code(403).send(errBody(403, "desktop loopback required"));
      return false;
    }
    return true;
  };

  app.get("/api/relay/status", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    return bridge.getStatus();
  });

  app.patch("/api/relay/config", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    const parsed = PatchRelayConfigSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply
        .code(400)
        .send(errBody(400, parsed.error.issues[0]?.message ?? "invalid relay config payload"));
    }
    if (typeof parsed.data.relayUrl === "string") {
      try {
        assertSecureRelayUrl(parsed.data.relayUrl);
      } catch (err) {
        return reply
          .code(400)
          .send(errBody(400, err instanceof Error ? err.message : "invalid relay URL"));
      }
    }
    try {
      const updated = await bridge.patchConfig({
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        ...(parsed.data.relayUrl !== undefined ? { relayUrl: parsed.data.relayUrl } : {}),
        ...(parsed.data.rotateRoom !== undefined ? { rotateRoom: parsed.data.rotateRoom } : {}),
      });
      return {
        enabled: updated.enabled,
        relayUrl: updated.relayUrl ?? DEFAULT_RELAY_URL,
        defaultRelayUrl: DEFAULT_RELAY_URL,
        isCustomRelay: updated.relayUrl !== null,
        roomId: updated.roomId,
        epoch: updated.epoch,
        updatedAt: updated.updatedAt,
      };
    } catch (err) {
      return reply
        .code(400)
        .send(errBody(400, err instanceof Error ? err.message : "invalid relay config"));
    }
  });

  app.post("/api/relay/pair", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    const parsed = CreateRelayPairingSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply
        .code(400)
        .send(errBody(400, parsed.error.issues[0]?.message ?? "invalid pairing request"));
    }
    try {
      const created = await bridge.createPairing(parsed.data.label);
      if (repos) {
        auditLog(repos, req, "relay.pairing.create", { type: "relay_pairing", id: created.pairingId }, "ok", {
          expiresAt: created.expiresAt,
          epoch: created.epoch,
        });
      }
      return created;
    } catch (err) {
      return reply
        .code(400)
        .send(errBody(400, err instanceof Error ? err.message : "cannot create pairing"));
    }
  });

  app.get("/api/relay/devices", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    return bridge.listDevicesPublic();
  });

  app.delete("/api/relay/devices/:id", async (req, reply) => {
    if (!requireDesktop(req, reply)) return;
    const { id } = req.params as { id: string };
    const existing = bridge.repo.getDevice(id);
    if (!existing) {
      return reply.code(404).send(errBody(404, "device not found"));
    }
    const outcome = bridge.revokeDevice(id);
    if (repos) {
      auditLog(repos, req, "relay.device.revoke", { type: "relay_device", id }, "ok", {
        epoch: outcome.epoch,
      });
    }
    return { ok: true, id, revoked: outcome.revoked, epoch: outcome.epoch };
  });
}
