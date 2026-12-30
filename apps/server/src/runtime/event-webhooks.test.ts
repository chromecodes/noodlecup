import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  computeWebhookHmac,
  createFileWebhookSourceStore,
  createSlidingWindowLimiter,
  eventAllowed,
  GENERIC_EVENT_HEADER,
  GENERIC_SIGNATURE_HEADER,
  GENERIC_TIMESTAMP_HEADER,
  GITHUB_EVENT_HEADER,
  GITHUB_SIGNATURE_HEADER,
  MAX_WEBHOOK_PAYLOAD_BYTES,
  readWebhookEventType,
  SENTRY_SIGNATURE_HEADER,
  verifyWebhookSignature,
  webhookSecretRef,
  WEBHOOK_REPLAY_WINDOW_MS,
  type WebhookSource,
} from "./event-webhooks.js";

const SECRET = "whsec_test_0123456789abcdef";
const BODY = Buffer.from(JSON.stringify({ action: "opened", number: 7 }), "utf8");

function sig(body: Buffer, secret = SECRET, prefix = "sha256="): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex");
}

// ---------------------------------------------------------------------------
// Signature verification
// ---------------------------------------------------------------------------

describe("verifyWebhookSignature — generic provider", () => {
  it("accepts a valid signature over the raw body", () => {
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: { [GENERIC_SIGNATURE_HEADER]: sig(BODY) },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: true });
  });

  it("accepts a valid timestamped signature and enforces the replay window", () => {
    const now = 1_800_000_000_000;
    const tsSec = Math.floor(now / 1000);
    const covered = Buffer.concat([Buffer.from(String(tsSec), "utf8"), Buffer.from([0x2e]), BODY]);
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: {
        [GENERIC_SIGNATURE_HEADER]: sig(covered),
        [GENERIC_TIMESTAMP_HEADER]: String(tsSec),
      },
      secret: SECRET,
      now,
    });
    expect(res.ok).toBe(true);

    const expired = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: {
        [GENERIC_SIGNATURE_HEADER]: sig(covered),
        [GENERIC_TIMESTAMP_HEADER]: String(tsSec),
      },
      secret: SECRET,
      now: now + WEBHOOK_REPLAY_WINDOW_MS + 1000,
    });
    expect(expired).toEqual({ ok: false, reason: "replay_window_expired" });

    const fresh = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: {
        [GENERIC_SIGNATURE_HEADER]: sig(covered),
        [GENERIC_TIMESTAMP_HEADER]: String(tsSec),
      },
      secret: SECRET,
      now: now - WEBHOOK_REPLAY_WINDOW_MS,
    });
    expect(fresh.ok).toBe(true);
  });

  it("rejects a tampered body with signature_mismatch", () => {
    const tampered = Buffer.from(BODY.toString("utf8").replace("opened", "closed"), "utf8");
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: tampered,
      headers: { [GENERIC_SIGNATURE_HEADER]: sig(BODY) },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a wrong-secret signature", () => {
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: { [GENERIC_SIGNATURE_HEADER]: sig(BODY, "whsec_other") },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects missing and malformed signature headers", () => {
    expect(
      verifyWebhookSignature({ provider: "generic", rawBody: BODY, headers: {}, secret: SECRET }),
    ).toEqual({ ok: false, reason: "missing_signature" });

    for (const bad of ["deadbeef", "sha256=short", "md5=" + "a".repeat(64), "sha256=" + "g".repeat(64), ""]) {
      const res = verifyWebhookSignature({
        provider: "generic",
        rawBody: BODY,
        headers: { [GENERIC_SIGNATURE_HEADER]: bad },
        secret: SECRET,
      });
      expect(res.ok).toBe(false);
      expect(["invalid_signature_format", "missing_signature"]).toContain(res.reason);
    }
  });

  it("rejects invalid timestamps honestly", () => {
    const base = {
      provider: "generic" as const,
      rawBody: BODY,
      secret: SECRET,
      headers: {
        [GENERIC_SIGNATURE_HEADER]: sig(BODY),
        [GENERIC_TIMESTAMP_HEADER]: "not-a-number",
      },
    };
    expect(verifyWebhookSignature(base)).toEqual({ ok: false, reason: "invalid_timestamp" });
  });

  it("is constant-time-safe on wrong-length digests (returns mismatch, no throw)", () => {
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: { [GENERIC_SIGNATURE_HEADER]: "sha256=" + "a".repeat(32) },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: false, reason: "invalid_signature_format" });
  });

  it("accepts header arrays (Node lower-cases duplicated header names)", () => {
    const res = verifyWebhookSignature({
      provider: "generic",
      rawBody: BODY,
      headers: { [GENERIC_SIGNATURE_HEADER]: [sig(BODY)] },
      secret: SECRET,
    });
    expect(res.ok).toBe(true);
  });
});

describe("verifyWebhookSignature — github provider", () => {
  it("accepts x-hub-signature-256 with sha256= prefix", () => {
    const res = verifyWebhookSignature({
      provider: "github",
      rawBody: BODY,
      headers: { [GITHUB_SIGNATURE_HEADER]: sig(BODY) },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: true });
  });

  it("rejects tampered bodies and missing headers", () => {
    expect(
      verifyWebhookSignature({ provider: "github", rawBody: BODY, headers: {}, secret: SECRET }),
    ).toEqual({ ok: false, reason: "missing_signature" });
    expect(
      verifyWebhookSignature({
        provider: "github",
        rawBody: BODY,
        headers: { [GITHUB_SIGNATURE_HEADER]: sig(Buffer.from("other")) },
        secret: SECRET,
      }),
    ).toEqual({ ok: false, reason: "signature_mismatch" });
  });
});

describe("verifyWebhookSignature — sentry provider", () => {
  it("accepts a raw-hex sentry-hook-signature (no sha256= prefix)", () => {
    const res = verifyWebhookSignature({
      provider: "sentry",
      rawBody: BODY,
      headers: { [SENTRY_SIGNATURE_HEADER]: sig(BODY, SECRET, "") },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: true });
  });

  it("rejects the sha256= prefixed form (invalid format for sentry)", () => {
    const res = verifyWebhookSignature({
      provider: "sentry",
      rawBody: BODY,
      headers: { [SENTRY_SIGNATURE_HEADER]: sig(BODY) },
      secret: SECRET,
    });
    expect(res).toEqual({ ok: false, reason: "invalid_signature_format" });
  });
});

describe("event type headers & allowlist", () => {
  it("reads the provider-specific event header", () => {
    expect(readWebhookEventType("github", { [GITHUB_EVENT_HEADER]: "push" })).toBe("push");
    expect(readWebhookEventType("generic", { [GENERIC_EVENT_HEADER]: "deploy.done" })).toBe("deploy.done");
    expect(readWebhookEventType("generic", {})).toBeNull();
  });

  it("empty allowlist allows all; populated allowlist matches exactly", () => {
    const all: Pick<WebhookSource, "eventAllowlist"> = { eventAllowlist: [] };
    expect(eventAllowed(all, null)).toBe(true);

    const scoped = { eventAllowlist: ["push", "pull_request"] };
    expect(eventAllowed(scoped, "push")).toBe(true);
    expect(eventAllowed(scoped, "issues")).toBe(false);
    expect(eventAllowed(scoped, null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Sliding-window rate limiter
// ---------------------------------------------------------------------------

describe("createSlidingWindowLimiter", () => {
  it("admits up to max hits per window, then blocks", () => {
    const limiter = createSlidingWindowLimiter({ windowMs: 1000, max: 3, now: () => 5000 });
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    expect(limiter.take("b")).toBe(true); // independent key
  });

  it("frees slots as the window slides", () => {
    let t = 0;
    const limiter = createSlidingWindowLimiter({ windowMs: 1000, max: 2, now: () => t });
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(false);
    t = 1001; // both old hits expired
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(false);
    expect(limiter.retryAfterSec("k")).toBeGreaterThan(0);
  });

  it("reports retryAfterSec and supports reset", () => {
    const limiter = createSlidingWindowLimiter({ windowMs: 60_000, max: 1, now: () => 10_000 });
    limiter.take("k");
    expect(limiter.retryAfterSec("k")).toBe(60);
    limiter.reset();
    expect(limiter.take("k")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// WebhookSourceStore — atomic file adapter, zero secrets on disk
// ---------------------------------------------------------------------------

describe("createFileWebhookSourceStore", () => {
  it("round-trips sources atomically with mode 0600", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-webhooks-"));
    try {
      const file = join(dir, "webhooks.json");
      const store = createFileWebhookSourceStore({ file, now: () => 1234 });
      const created = store.create({
        name: "Deploy hook",
        provider: "generic",
        eventAllowlist: ["deploy.done"],
      });
      expect(created.secretRef).toBe(webhookSecretRef(created.id));
      expect(existsSync(file)).toBe(true);

      const mode = statSync(file).mode & 0o777;
      expect(mode).toBe(0o600);

      // Fresh store instance reads the same data back.
      const reloaded = createFileWebhookSourceStore({ file });
      expect(reloaded.list()).toHaveLength(1);
      expect(reloaded.get(created.id)?.name).toBe("Deploy hook");
      expect(reloaded.get(created.id)?.eventAllowlist).toEqual(["deploy.done"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("patches and deletes sources", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-webhooks-"));
    try {
      const store = createFileWebhookSourceStore({ file: join(dir, "webhooks.json") });
      const s = store.create({ name: "CI", provider: "github" });
      const patched = store.patch(s.id, { enabled: false, eventAllowlist: ["push"] });
      expect(patched?.enabled).toBe(false);
      expect(patched?.eventAllowlist).toEqual(["push"]);
      expect(store.patch("nope", { enabled: true })).toBeNull();
      expect(store.delete(s.id)).toBe(true);
      expect(store.delete(s.id)).toBe(false);
      expect(store.get(s.id)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never persists plaintext secret values — secretRef only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-webhooks-"));
    try {
      const file = join(dir, "webhooks.json");
      const store = createFileWebhookSourceStore({ file });
      store.create({ name: "Sentry relay", provider: "sentry" });
      const raw = readFileSync(file, "utf8");
      expect(raw).not.toContain("whsec_");
      expect(raw).not.toContain("super-secret-value");
      const parsed = JSON.parse(raw) as { sources: Array<Record<string, unknown>> };
      for (const source of parsed.sources) {
        expect(Object.keys(source)).not.toContain("secret");
        expect(typeof source.secretRef).toBe("string");
        expect(source.secretRef).not.toContain("whsec_");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("strips smuggled plaintext secret keys before persisting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-webhooks-"));
    try {
      const file = join(dir, "webhooks.json");
      const store = createFileWebhookSourceStore({ file });
      const s = store.create({ name: "Guard", provider: "generic" });
      // Defensive: a caller writes a smuggled secret key into the live object
      // then forces a patch — the sanitizer must strip it before disk.
      store.patch(s.id, { name: "Guard2" });
      const smuggled = store.get(s.id) as unknown as Record<string, unknown>;
      smuggled.secret = "plaintext-leak";
      store.patch(s.id, { enabled: false });
      const raw = readFileSync(file, "utf8");
      expect(raw).not.toContain("plaintext-leak");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tolerates a missing or corrupt file (empty store, no throw)", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-webhooks-"));
    try {
      expect(createFileWebhookSourceStore({ file: join(dir, "missing.json") }).list()).toEqual([]);

      const corrupt = join(dir, "corrupt.json");
      writeFileSync(corrupt, "{not json", "utf8");
      expect(createFileWebhookSourceStore({ file: corrupt }).list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps MAX_WEBHOOK_PAYLOAD_BYTES at 256 KB", () => {
    expect(MAX_WEBHOOK_PAYLOAD_BYTES).toBe(262_144);
  });

  it("covers raw-body bytes exactly (computeWebhookHmac matches manual HMAC)", () => {
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80]);
    const expected = createHmac("sha256", SECRET).update(binary).digest("hex");
    expect(computeWebhookHmac(SECRET, binary)).toBe(expected);
  });
});
