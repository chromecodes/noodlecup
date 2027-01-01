import { describe, expect, it, vi } from "vitest";
import type { SecretStore } from "../secrets/store.js";
import { RelayPushWakeDispatcher, WakePayloadSchema } from "./relay-push-wake.js";

const payload = { type: "wake", hostHintId: "host-1", event: "message", ts: 1_700_000_000_000 };
const target = { hostHintId: "host-1", kind: "unifiedpush", endpointRef: "push.endpoint.host-1", serverKeyRef: "push.serverKey" };
const endpointUrl = "https://push.example.test/send";
const serverKeyValue = "server-key-value-for-test";

function fakeStore(map: Record<string, string>): SecretStore {
  return {
    get: vi.fn(async (ref: string) => map[ref] ?? null),
    set: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
    backend: () => "encrypted-file",
  };
}

function okFetch(status = 202) {
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status })) as never;
}

describe("RelayPushWakeDispatcher", () => {
  it("sends only the strict wake payload and never returns secrets", async () => {
    const fetchImpl = okFetch();
    const d = new RelayPushWakeDispatcher({ secretStore: fakeStore({ "push.endpoint.host-1": endpointUrl, "push.serverKey": serverKeyValue }), fetchImpl });
    const r = await d.dispatch(payload, target);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain(serverKeyValue);
    expect(JSON.stringify(r)).not.toContain(endpointUrl);
    const call = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!;
    expect(call[0]).toBe(endpointUrl);
    const init = call[1] as { method: string; body: string; headers: Record<string, string> };
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(payload);
    expect(init.headers.authorization).toBe(`Bearer ${serverKeyValue}`);
  });

  it.each(["text", "body", "title", "threadTitle", "note", "token", "extra"])(
    "rejects payload carrying forbidden key %s",
    async (key) => {
      const d = new RelayPushWakeDispatcher({ secretStore: fakeStore({ "push.endpoint.host-1": endpointUrl }), fetchImpl: okFetch() });
      const r = await d.dispatch({ ...payload, [key]: "leaked plaintext" }, target);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("invalid_payload");
      expect(WakePayloadSchema.safeParse({ ...payload, [key]: "x" }).success).toBe(false);
    },
  );

  it("reports unconfigured honestly when SecretStore has no endpoint", async () => {
    const d = new RelayPushWakeDispatcher({ secretStore: fakeStore({}), fetchImpl: okFetch() });
    const r = await d.dispatch(payload, target);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.configured).toBe(false);
      expect(r.code).toBe("endpoint_not_configured");
    }
  });

  it("reports unconfigured when no SecretStore is injected", async () => {
    const d = new RelayPushWakeDispatcher({ fetchImpl: okFetch() });
    const r = await d.dispatch(payload, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.configured).toBe(false);
  });

  it("enforces per-host cooldown with injectable now", async () => {
    let nowMs = 1_000_000;
    const d = new RelayPushWakeDispatcher({
      secretStore: fakeStore({ "push.endpoint.host-1": endpointUrl }),
      fetchImpl: okFetch(),
      now: () => nowMs,
      cooldownMs: 30_000,
    });
    expect((await d.dispatch(payload, target)).ok).toBe(true);
    const second = await d.dispatch(payload, target);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe("cooldown");
      expect(second.retryAfterMs).toBe(30_000);
    }
    nowMs += 30_001;
    expect((await d.dispatch(payload, target)).ok).toBe(true);
  });

  it("rejects non-https endpoints unless loopback http is opted in", async () => {
    const httpUrl = "http://push.example.test/send";
    const d = new RelayPushWakeDispatcher({ secretStore: fakeStore({ "push.endpoint.host-1": httpUrl }), fetchImpl: okFetch() });
    const r = await d.dispatch(payload, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("invalid_endpoint");

    const loopback = new RelayPushWakeDispatcher({
      secretStore: fakeStore({ "push.endpoint.host-1": "http://127.0.0.1:8911/wake" }),
      fetchImpl: okFetch(),
      allowLoopbackHttp: true,
    });
    expect((await loopback.dispatch(payload, target)).ok).toBe(true);
  });

  it("rejects mismatched hostHintId target", async () => {
    const d = new RelayPushWakeDispatcher({ secretStore: fakeStore({ "push.endpoint.host-1": endpointUrl }), fetchImpl: okFetch() });
    const r = await d.dispatch(payload, { ...target, hostHintId: "host-2" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("invalid_target");
  });

  it("treats endpoint rejection honestly without leaking body", async () => {
    const d = new RelayPushWakeDispatcher({
      secretStore: fakeStore({ "push.endpoint.host-1": endpointUrl }),
      fetchImpl: okFetch(500),
    });
    const r = await d.dispatch(payload, target);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("push_rejected");
  });
});
