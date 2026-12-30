import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify, { type FastifyInstance } from "fastify";
import { createFileWebhookSourceStore, createSlidingWindowLimiter, GENERIC_EVENT_HEADER, GENERIC_SIGNATURE_HEADER, GENERIC_TIMESTAMP_HEADER, GITHUB_EVENT_HEADER, GITHUB_SIGNATURE_HEADER, SENTRY_SIGNATURE_HEADER, webhookSecretRef, type WebhookSecretStore } from "./event-webhooks.js";
import { registerWebhookRoutes, type VerifiedWebhookEvent, type WebhookRoutesContext } from "./webhook-routes.js";

const SECRET = "whsec_route_test_secret_01";
const BODY = Buffer.from(JSON.stringify({ zen: "Design for failure." }), "utf8");

function sig(body: Buffer = BODY, secret = SECRET, prefix = "sha256="): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex");
}

function tsSig(tsSec: string, body: Buffer = BODY, secret = SECRET): string {
  const covered = Buffer.concat([Buffer.from(tsSec, "utf8"), Buffer.from([0x2e]), body]);
  return "sha256=" + createHmac("sha256", secret).update(covered).digest("hex");
}

/** In-memory SecretStore seam (no disk, no keychain in tests). */
function memorySecretStore(initial: Record<string, string> = {}): WebhookSecretStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: async (ref) => values.get(ref) ?? null,
    set: async (ref, value) => void values.set(ref, value),
    delete: async (ref) => void values.delete(ref),
  };
}

interface Harness {
  app: FastifyInstance;
  ctx: WebhookRoutesContext;
  secretStore: ReturnType<typeof memorySecretStore>;
  events: VerifiedWebhookEvent[];
  dir: string;
  cleanup: () => void;
}

function buildHarness(opts: Partial<WebhookRoutesContext> = {}): Harness {
  const app = Fastify();
  const secretStore = memorySecretStore();
  const dir = mkdtempSync(join(tmpdir(), "nc-webhook-routes-"));
  const events: VerifiedWebhookEvent[] = [];
  const ctx: WebhookRoutesContext = {
    store: createFileWebhookSourceStore({ file: join(dir, "webhooks.json") }),
    secretStore,
    onVerifiedEvent: (e) => void events.push(e),
    ...opts,
  };
  registerWebhookRoutes(app, ctx);
  return {
    app,
    ctx,
    secretStore,
    events,
    dir,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function createSource(
  h: Harness,
  overrides: Partial<{ provider: string; name: string; enabled: boolean; eventAllowlist: string[]; secret: string }> = {},
): Promise<{ id: string; provider: string }> {
  const res = await h.app.inject({
    method: "POST",
    url: "/api/webhooks/sources",
    payload: {
      name: overrides.name ?? "Test hook",
      provider: overrides.provider ?? "generic",
      secret: overrides.secret ?? SECRET,
      ...(overrides.enabled !== undefined ? { enabled: overrides.enabled } : {}),
      ...(overrides.eventAllowlist !== undefined ? { eventAllowlist: overrides.eventAllowlist } : {}),
    },
  });
  expect(res.statusCode).toBe(201);
  const json = res.json() as { id: string; provider: string; hasSecret: boolean };
  expect(json.hasSecret).toBe(true);
  return { id: json.id, provider: json.provider };
}

// ---------------------------------------------------------------------------
// Source CRUD
// ---------------------------------------------------------------------------

describe("webhook source CRUD routes", () => {
  it("creates, lists, patches, and deletes sources; never echoes secrets", async () => {
    const h = buildHarness();
    try {
      const created = await createSource(h, { eventAllowlist: ["deploy.done"] });
      expect(created.provider).toBe("generic");

      const list = await h.app.inject({ method: "GET", url: "/api/webhooks/sources" });
      expect(list.statusCode).toBe(200);
      const sources = (list.json() as { sources: Array<Record<string, unknown>> }).sources;
      expect(sources).toHaveLength(1);
      const view = sources[0]!;
      expect(view.hasSecret).toBe(true);
      expect(view.eventAllowlist).toEqual(["deploy.done"]);
      expect(Object.keys(view)).not.toContain("secret");
      expect(Object.keys(view)).not.toContain("secretRef");
      expect(JSON.stringify(list.body)).not.toContain(SECRET);

      const patched = await h.app.inject({
        method: "PATCH",
        url: `/api/webhooks/sources/${created.id}`,
        payload: { enabled: false },
      });
      expect(patched.statusCode).toBe(200);
      expect((patched.json() as { enabled: boolean }).enabled).toBe(false);

      const rotated = await h.app.inject({
        method: "PATCH",
        url: `/api/webhooks/sources/${created.id}`,
        payload: { secret: "whsec_rotated_secret_99" },
      });
      expect(rotated.statusCode).toBe(200);
      expect(h.secretStore.values.get(webhookSecretRef(created.id))).toBe("whsec_rotated_secret_99");
      expect(rotated.body).not.toContain("whsec_rotated_secret_99");

      const removed = await h.app.inject({ method: "DELETE", url: `/api/webhooks/sources/${created.id}` });
      expect(removed.statusCode).toBe(200);
      expect(h.secretStore.values.has(webhookSecretRef(created.id))).toBe(false);
      const after = await h.app.inject({ method: "GET", url: "/api/webhooks/sources" });
      expect((after.json() as { sources: unknown[] }).sources).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("rejects invalid payloads with zod messages and unknown ids with 404", async () => {
    const h = buildHarness();
    try {
      const shortSecret = await h.app.inject({
        method: "POST",
        url: "/api/webhooks/sources",
        payload: { name: "x", provider: "generic", secret: "tiny" },
      });
      expect(shortSecret.statusCode).toBe(400);

      const badProvider = await h.app.inject({
        method: "POST",
        url: "/api/webhooks/sources",
        payload: { name: "x", provider: "carrier-pigeon", secret: SECRET },
      });
      expect(badProvider.statusCode).toBe(400);

      const missing = await h.app.inject({
        method: "PATCH",
        url: "/api/webhooks/sources/no-such-id",
        payload: { enabled: true },
      });
      expect(missing.statusCode).toBe(404);

      const delMissing = await h.app.inject({ method: "DELETE", url: "/api/webhooks/sources/no-such-id" });
      expect(delMissing.statusCode).toBe(404);
    } finally {
      h.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// Ingest route — raw-body HMAC verification
// ---------------------------------------------------------------------------

describe("POST /api/webhooks/ingest/:sourceId", () => {
  it("verifies a valid generic signature over the exact raw bytes", async () => {
    const h = buildHarness();
    try {
      const { id } = await createSource(h);
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ accepted: true, source: id, event: null });
      expect(h.events).toHaveLength(1);
      expect(h.events[0]!.byteLength).toBe(BODY.length);
    } finally {
      h.cleanup();
    }
  });

  it("verifies raw bytes even for non-UTF8 binary bodies", async () => {
    const h = buildHarness();
    try {
      const { id } = await createSource(h);
      const binary = Buffer.from([0x80, 0xfe, 0x00, 0x01, 0xff]);
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/octet-stream", [GENERIC_SIGNATURE_HEADER]: sig(binary) },
        payload: binary,
      });
      expect(res.statusCode).toBe(200);
      expect(h.events[0]!.byteLength).toBe(binary.length);
    } finally {
      h.cleanup();
    }
  });

  it("rejects tampered bodies with 401 + reason (no secret leakage)", async () => {
    const h = buildHarness();
    try {
      const { id } = await createSource(h);
      const tampered = Buffer.from(BODY.toString("utf8").replace("failure", "success"), "utf8");
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: tampered,
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ reason: "signature_mismatch" });
      expect(res.body).not.toContain(SECRET);
      expect(h.events).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("enforces the ±5 min replay window on timestamped generic signatures", async () => {
    const now = 1_700_000_000_000;
    const h = buildHarness({ now: () => now });
    try {
      const { id } = await createSource(h);
      const tsSec = String(Math.floor(now / 1000));
      const okRes = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: {
          "content-type": "application/json",
          [GENERIC_SIGNATURE_HEADER]: tsSig(tsSec),
          [GENERIC_TIMESTAMP_HEADER]: tsSec,
        },
        payload: BODY,
      });
      expect(okRes.statusCode).toBe(200);

      const stale = String(Math.floor((now - 6 * 60_000) / 1000));
      const staleRes = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: {
          "content-type": "application/json",
          [GENERIC_SIGNATURE_HEADER]: tsSig(stale),
          [GENERIC_TIMESTAMP_HEADER]: stale,
        },
        payload: BODY,
      });
      expect(staleRes.statusCode).toBe(401);
      expect((staleRes.json() as { reason?: string }).reason).toBe("replay_window_expired");
    } finally {
      h.cleanup();
    }
  });

  it("verifies github and sentry providers against their real headers", async () => {
    const h = buildHarness();
    try {
      const gh = await createSource(h, { provider: "github", eventAllowlist: ["push"] });
      const ghOk = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${gh.id}`,
        headers: { "content-type": "application/json", [GITHUB_SIGNATURE_HEADER]: sig(), [GITHUB_EVENT_HEADER]: "push" },
        payload: BODY,
      });
      expect(ghOk.statusCode).toBe(200);
      expect((ghOk.json() as { event: string | null }).event).toBe("push");

      const ghFiltered = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${gh.id}`,
        headers: { "content-type": "application/json", [GITHUB_SIGNATURE_HEADER]: sig(), [GITHUB_EVENT_HEADER]: "issues" },
        payload: BODY,
      });
      expect(ghFiltered.statusCode).toBe(202);
      expect(ghFiltered.json()).toEqual({ accepted: false, reason: "event_not_allowed" });

      const sentry = await createSource(h, { provider: "sentry", name: "Sentry" });
      const sentryOk = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${sentry.id}`,
        headers: { "content-type": "application/json", [SENTRY_SIGNATURE_HEADER]: sig(BODY, SECRET, "") },
        payload: BODY,
      });
      expect(sentryOk.statusCode).toBe(200);
    } finally {
      h.cleanup();
    }
  });

  it("returns 404 unknown source, 409 disabled source, 401 missing signature", async () => {
    const h = buildHarness();
    try {
      const missing = await h.app.inject({
        method: "POST",
        url: "/api/webhooks/ingest/no-such-source",
        headers: { "content-type": "application/json" },
        payload: BODY,
      });
      expect(missing.statusCode).toBe(404);

      const { id } = await createSource(h, { enabled: false });
      const disabled = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(disabled.statusCode).toBe(409);

      const { id: enabledId } = await createSource(h, { name: "enabled" });
      const noSig = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${enabledId}`,
        headers: { "content-type": "application/json" },
        payload: BODY,
      });
      expect(noSig.statusCode).toBe(401);
      expect((noSig.json() as { reason?: string }).reason).toBe("missing_signature");
    } finally {
      h.cleanup();
    }
  });

  it("rejects oversized payloads with 413 before verification", async () => {
    const h = buildHarness();
    try {
      const { id } = await createSource(h);
      const big = Buffer.alloc(256 * 1024 + 1, 0x61);
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/octet-stream", [GENERIC_SIGNATURE_HEADER]: sig(big) },
        payload: big,
      });
      expect(res.statusCode).toBe(413);
    } finally {
      h.cleanup();
    }
  });

  it("accepts payloads exactly at the 256 KB cap when signed", async () => {
    const h = buildHarness();
    try {
      const { id } = await createSource(h);
      const exact = Buffer.alloc(256 * 1024, 0x62);
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/octet-stream", [GENERIC_SIGNATURE_HEADER]: sig(exact) },
        payload: exact,
      });
      expect(res.statusCode).toBe(200);
    } finally {
      h.cleanup();
    }
  });

  it("rate-limits per source with 429 + retry-after, without blocking other sources", async () => {
    const now = { t: 1_000_000 };
    const limiter = createSlidingWindowLimiter({ windowMs: 60_000, max: 2, now: () => now.t });
    const h = buildHarness({ limiter, now: () => now.t });
    try {
      const a = await createSource(h, { name: "A" });
      const b = await createSource(h, { name: "B" });
      const ok1 = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${a.id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(ok1.statusCode).toBe(200);
      await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${a.id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      const third = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${a.id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(third.statusCode).toBe(429);
      expect(third.headers["retry-after"]).toBeDefined();

      const other = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${b.id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(other.statusCode).toBe(200);
    } finally {
      h.cleanup();
    }
  });

  it("surfaces handler failures as 500 with a generic message", async () => {
    const h = buildHarness({ onVerifiedEvent: () => { throw new Error("boom"); } });
    try {
      const { id } = await createSource(h);
      const res = await h.app.inject({
        method: "POST",
        url: `/api/webhooks/ingest/${id}`,
        headers: { "content-type": "application/json", [GENERIC_SIGNATURE_HEADER]: sig() },
        payload: BODY,
      });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain("boom");
    } finally {
      h.cleanup();
    }
  });

  it("leaves zero plaintext secrets in the on-disk store", async () => {
    const h = buildHarness();
    try {
      await createSource(h, { secret: "whsec_disk_probe_123456" });
      const raw = readFileSync(join(h.dir, "webhooks.json"), "utf8");
      expect(raw).not.toContain("whsec_disk_probe_123456");
      expect(raw).toContain("secretRef");
    } finally {
      h.cleanup();
    }
  });

  it("does not disturb app-wide JSON parsing (encapsulated raw parser)", async () => {
    const h = buildHarness();
    try {
      h.app.post("/api/echo", async (req) => ({ got: req.body ?? null }));
      const echo = await h.app.inject({
        method: "POST",
        url: "/api/echo",
        headers: { "content-type": "application/json" },
        payload: { hello: "world" },
      });
      expect(echo.statusCode).toBe(200);
      expect((echo.json() as { got: { hello: string } }).got.hello).toBe("world");

      const post = await h.app.inject({
        method: "POST",
        url: "/api/webhooks/sources",
        headers: { "content-type": "application/json" },
        payload: { name: "still json", provider: "github", secret: SECRET },
      });
      expect(post.statusCode).toBe(201);
    } finally {
      h.cleanup();
    }
  });
});
