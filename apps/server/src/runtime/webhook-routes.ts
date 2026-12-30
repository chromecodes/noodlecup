/**
 * Fastify route plugin for generic HMAC-verified event webhooks
 * (webhooks-tool-profiles-and-ui-debug blueprint §1.4).
 *
 * Registered once from `app.ts` (see blueprint §Integration Wiring). Zero SQL —
 * sources go through `WebhookSourceStore`, secret values through `SecretStore`.
 * The ingest route keeps the exact raw request bytes for HMAC verification via
 * an encapsulated content-type parser, so JSON parsing elsewhere is unaffected.
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createSlidingWindowLimiter,
  eventAllowed,
  MAX_WEBHOOK_PAYLOAD_BYTES,
  readWebhookEventType,
  verifyWebhookSignature,
  webhookSecretRef,
  WEBHOOK_PROVIDERS,
  type NewWebhookSource,
  type SlidingWindowLimiter,
  type WebhookProvider,
  type WebhookSecretStore,
  type WebhookSource,
  type WebhookSourceStore,
} from "./event-webhooks.js";

// ---------------------------------------------------------------------------
// Context & schemas
// ---------------------------------------------------------------------------

export interface VerifiedWebhookEvent {
  source: WebhookSource;
  provider: WebhookProvider;
  /** Provider event type header value, or null when absent. */
  event: string | null;
  byteLength: number;
  receivedAt: number;
}

export interface WebhookRoutesContext {
  store: WebhookSourceStore;
  secretStore: WebhookSecretStore;
  /**
   * Seam for launching/waking a thread + recording an audit event. A throw
   * surfaces as HTTP 500 with a generic message (no internal details).
   */
  onVerifiedEvent?: (event: VerifiedWebhookEvent) => void | Promise<void>;
  /** Per-source sliding-window limiter; defaults to 60 req / 60 s. */
  limiter?: SlidingWindowLimiter;
  /** Injectable clock for replay-window tests. */
  now?: () => number;
  /** Payload cap override (tests); defaults to `MAX_WEBHOOK_PAYLOAD_BYTES`. */
  maxBodyBytes?: number;
}

const CreateSourceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.enum(WEBHOOK_PROVIDERS),
  /** Write-only: stored in SecretStore, never echoed back. */
  secret: z.string().min(8).max(512),
  enabled: z.boolean().optional(),
  eventAllowlist: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
});

const PatchSourceSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    provider: z.enum(WEBHOOK_PROVIDERS).optional(),
    secret: z.string().min(8).max(512).optional(),
    enabled: z.boolean().optional(),
    eventAllowlist: z.array(z.string().trim().min(1).max(120)).max(50).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "empty patch" });

/** Client-facing source metadata — secretRef and secret value never leave the server. */
export interface WebhookSourceView {
  id: string;
  name: string;
  provider: WebhookProvider;
  enabled: boolean;
  eventAllowlist: string[];
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
}

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function toView(source: WebhookSource, hasSecret: boolean): WebhookSourceView {
  return {
    id: source.id,
    name: source.name,
    provider: source.provider,
    enabled: source.enabled,
    eventAllowlist: [...source.eventAllowlist],
    hasSecret,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

export function registerWebhookRoutes(app: FastifyInstance, ctx: WebhookRoutesContext): void {
  const { store, secretStore } = ctx;
  const now = ctx.now ?? Date.now;
  const maxBodyBytes = ctx.maxBodyBytes ?? MAX_WEBHOOK_PAYLOAD_BYTES;
  const limiter =
    ctx.limiter ??
    createSlidingWindowLimiter({ windowMs: 60_000, max: 60, now });

  async function hasSecret(source: WebhookSource): Promise<boolean> {
    return (await secretStore.get(source.secretRef)) !== null;
  }

  // ---- Source management (JSON routes) ----

  app.get("/api/webhooks/sources", async () => {
    const sources = store.list();
    const views: WebhookSourceView[] = [];
    for (const source of sources) {
      views.push(toView(source, await hasSecret(source)));
    }
    return { sources: views };
  });

  app.post("/api/webhooks/sources", async (req, reply) => {
    const parsed = CreateSourceSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message ?? "invalid webhook source payload";
      return reply.code(400).send(bad(400, first));
    }
    const input = parsed.data;
    const created = store.create({
      name: input.name,
      provider: input.provider,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.eventAllowlist !== undefined ? { eventAllowlist: input.eventAllowlist } : {}),
    } satisfies NewWebhookSource);
    await secretStore.set(webhookSecretRef(created.id), input.secret);
    return reply.code(201).send(toView(created, true));
  });

  app.patch("/api/webhooks/sources/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = PatchSourceSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message ?? "invalid webhook source patch";
      return reply.code(400).send(bad(400, first));
    }
    const patch = parsed.data;
    const updated = store.patch(id, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.eventAllowlist !== undefined ? { eventAllowlist: patch.eventAllowlist ?? [] } : {}),
    });
    if (!updated) return reply.code(404).send(bad(404, "webhook source not found"));
    if (patch.secret !== undefined) {
      await secretStore.set(webhookSecretRef(id), patch.secret);
    }
    return toView(updated, await hasSecret(updated));
  });

  app.delete("/api/webhooks/sources/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const source = store.get(id);
    if (!source) return reply.code(404).send(bad(404, "webhook source not found"));
    const deleted = store.delete(id);
    if (!deleted) return reply.code(404).send(bad(404, "webhook source not found"));
    await secretStore.delete(webhookSecretRef(id)).catch(() => {
      /* secret already gone — deletion still succeeded */
    });
    return { ok: true, id };
  });

  // ---- Ingest (raw-body scope) ----
  // Encapsulated scope: the catch-all content-type parser keeps exact request
  // bytes (Buffer) for HMAC verification and applies ONLY inside this scope,
  // so the app-wide JSON parser is untouched.

  const GENERIC_FAILURE_MESSAGE = "webhook signature verification failed";

  void app.register(async function webhookIngestScope(scope) {
    // Explicit JSON override + catch-all: the child scope inherits the root
    // JSON parser otherwise, which would re-serialize the body and break HMAC
    // verification over exact bytes.
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => {
      done(null, body);
    });
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => {
      done(null, body);
    });

    scope.post("/api/webhooks/ingest/:sourceId", async (req, reply) => {
      const { sourceId } = req.params as { sourceId: string };

      const source = store.get(sourceId);
      if (!source) return reply.code(404).send(bad(404, "webhook source not found"));
      if (!source.enabled) return reply.code(409).send(bad(409, "webhook source is disabled"));

      if (!limiter.take(sourceId, now())) {
        const retryAfterSec = limiter.retryAfterSec(sourceId, now());
        return reply
          .code(429)
          .header("retry-after", String(retryAfterSec))
          .send(bad(429, `rate limit exceeded, retry in ${retryAfterSec}s`));
      }

      const rawBody = req.body as Buffer;
      const bodyLength = Buffer.isBuffer(rawBody) ? rawBody.length : 0;
      if (!Buffer.isBuffer(rawBody) || bodyLength > maxBodyBytes) {
        return reply.code(413).send(bad(413, "payload too large"));
      }

      const secret = await secretStore.get(source.secretRef);
      if (secret === null) {
        return reply.code(500).send(bad(500, "webhook source has no secret configured"));
      }

      const headers = req.headers as Record<string, string | string[] | undefined>;
      const verification = verifyWebhookSignature({
        provider: source.provider,
        rawBody,
        headers,
        secret,
        now: now(),
      });
      if (!verification.ok) {
        // Machine-readable `reason` only — never the secret, never the digest.
        return reply.code(401).send({ statusCode: 401, error: GENERIC_FAILURE_MESSAGE, reason: verification.reason });
      }

      const event = readWebhookEventType(source.provider, headers);
      if (!eventAllowed(source, event)) {
        return reply.code(202).send({ accepted: false, reason: "event_not_allowed" });
      }

      try {
        await ctx.onVerifiedEvent?.({
          source,
          provider: source.provider,
          event,
          byteLength: bodyLength,
          receivedAt: now(),
        });
      } catch {
        return reply.code(500).send(bad(500, "webhook event handler failed"));
      }

      return { accepted: true, source: source.id, event };
    });
  });
}

// Re-export so route tests (and app.ts wiring) can share one import surface.
export { bad as webhookBadResponse };
