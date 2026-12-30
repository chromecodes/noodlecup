import { describe, expect, it, vi } from "vitest";
import { createRepositories, openDb } from "@noodlecup/db";
import type { SecretStore } from "../secrets/store.js";
import {
  DEFAULT_ACTIVE_WINDOW_MS,
  DEFAULT_DEFER_DELAY_MS,
  DEFAULT_DESKTOP_ACK_TIMEOUT_MS,
  VAPID_PRIVATE_REF,
  VAPID_PUBLIC_REF,
  NotificationRouter,
  type NotificationWsEvent,
  type PushSender,
} from "./notification-router.js";

function createFakeClock(start = 1_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { fireAt: number; fn: () => void }>();

  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fireAt: now + ms, fn });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    pendingCount: () => timers.size,
    async advanceBy(ms: number) {
      const target = now + ms;
      while (true) {
        let earliestId: number | null = null;
        let earliestAt = Infinity;
        for (const [id, t] of timers) {
          if (t.fireAt <= target && t.fireAt < earliestAt) {
            earliestAt = t.fireAt;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = timers.get(earliestId)!;
        timers.delete(earliestId);
        now = entry.fireAt;
        entry.fn();
        await flushMicrotasks();
      }
      now = target;
      await flushMicrotasks();
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function createFixture() {
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  const secrets = new Map<string, string>();
  const secretStore: SecretStore = {
    backend: () => "encrypted-file",
    get: async (ref) => secrets.get(ref) ?? null,
    set: async (ref, value) => {
      secrets.set(ref, value);
    },
    delete: async (ref) => {
      secrets.delete(ref);
    },
  };
  const profile = repos.profiles.create({
    harnessId: "mock",
    name: "Default",
    authMethod: "oauth_cli",
  });
  const parentThread = repos.threads.create({ profileId: profile.id, title: "Parent" });
  const childThread = repos.threads.create({
    profileId: profile.id,
    title: "Child",
    parentThreadId: parentThread.id,
  });
  const device = repos.pairedDevices.create({
    actorId: "local-user",
    name: "Phone",
    tokenHash: "hash-device-1",
  });
  const events: NotificationWsEvent[] = [];
  const pushCalls: Array<{ endpoint: string; payload: any; vapidSubject: string }> = [];
  const sendPush: PushSender = vi.fn(async (sub, payload, vapid) => {
    pushCalls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), vapidSubject: vapid.subject });
  });
  const clock = createFakeClock();
  const router = new NotificationRouter({
    repos,
    secretStore,
    broadcast: (e) => events.push(e),
    sendPush,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  return { repos, secrets, parentThread, childThread, device, events, pushCalls, sendPush, clock, router };
}

describe("NotificationRouter", () => {
  it("stores VAPID private key only in SecretStore and never leaks it via getPublicKey", async () => {
    const { router, secrets } = createFixture();
    const [k1, k2] = await Promise.all([router.getPublicKey(), router.getPublicKey()]);
    expect(k1).toBe(k2);
    expect(k1.length).toBeGreaterThan(20);
    const priv = secrets.get(VAPID_PRIVATE_REF);
    const pub = secrets.get(VAPID_PUBLIC_REF);
    expect(pub).toBe(k1);
    expect(priv).toBeTruthy();
    expect(priv).not.toBe(k1);
    router.stop();
  });

  it("respects inherit / all / input-only / muted and childLevel resolution", async () => {
    const { repos, parentThread, childThread, device, events, pushCalls, router } = createFixture();
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/a",
      p256dh: "p",
      auth: "a",
      platform: "android",
    });

    // Default: parent="all", child="input-only".
    const childTurn = await router.notifyEvent({
      threadId: childThread.id,
      kind: "turn_complete",
      title: "Done",
      body: "Child finished",
      eventAt: childThread.updatedAt + 10,
    });
    expect(childTurn.webSent).toBe(false);
    expect(childTurn.mobileSent).toBe(0);

    const childPerm = await router.notifyEvent({
      threadId: childThread.id,
      kind: "permission_request",
      title: "Approve",
      body: "Allow shell?",
      eventAt: childThread.updatedAt + 20,
    });
    expect(childPerm.webSent).toBe(true);
    expect(childPerm.mobileSent).toBe(1);

    // Explicit thread mute overrides global default.
    repos.threads.patch(parentThread.id, { notificationLevel: "muted" });
    const mutedRes = await router.notifyEvent({
      threadId: parentThread.id,
      kind: "error",
      title: "Boom",
      body: "Error",
      eventAt: parentThread.updatedAt + 30,
    });
    expect(mutedRes.webSent).toBe(false);
    expect(mutedRes.mobileSent).toBe(0);

    // Explicit thread "all" overrides childLevel="muted".
    repos.notificationSettings.patch({ childLevel: "muted" });
    repos.threads.patch(childThread.id, { notificationLevel: "all" });
    const overrideRes = await router.notifyEvent({
      threadId: childThread.id,
      kind: "turn_complete",
      title: "X".repeat(120),
      body: "Y".repeat(250),
      eventAt: childThread.updatedAt + 40,
    });
    expect(overrideRes.webSent).toBe(true);
    expect(overrideRes.mobileSent).toBe(1);
    const lastEvent = events[events.length - 1];
    expect(lastEvent?.type).toBe("notification");
    if (lastEvent?.type === "notification") {
      expect(lastEvent.title.length).toBe(80);
      expect(lastEvent.body.length).toBe(180);
    }
    expect(pushCalls[pushCalls.length - 1]?.vapidSubject).toBe("mailto:noodlecup@example.com");
    router.stop();
  });

  it("defers mobile push on active desktop ack and cancels on markThreadRead", async () => {
    const { repos, parentThread, device, events, pushCalls, clock, router } = createFixture();
    repos.notificationSettings.patch({ activeDeviceFirst: true });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/a",
      p256dh: "p",
      auth: "a",
      platform: "android",
    });

    router.recordActivity("desktop");
    const eventAt = parentThread.updatedAt + 100;
    const res = await router.notifyEvent({
      threadId: parentThread.id,
      kind: "turn_complete",
      title: "Done",
      body: "Ready",
      eventAt,
    });
    expect(res.webSent).toBe(true);
    expect(res.mobileSent).toBe(0);
    expect(res.deferred).toBe(true);
    expect(pushCalls).toHaveLength(0);

    // Desktop ack arrives before 5s timeout -> defers mobile by 90s.
    router.ackNotification(`noodlecup-thread-${parentThread.id}`);
    await clock.advanceBy(DEFAULT_DESKTOP_ACK_TIMEOUT_MS + 1_000);
    expect(pushCalls).toHaveLength(0);

    // Mark read before 90s -> cancels deferred mobile push (only dismiss push fires).
    await router.markThreadRead(parentThread.id, eventAt);
    expect(events.some((e) => e.type === "thread_read" && e.threadId === parentThread.id)).toBe(true);
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]?.payload).toEqual({
      action: "dismiss",
      tag: `noodlecup-thread-${parentThread.id}`,
    });

    await clock.advanceBy(DEFAULT_DEFER_DELAY_MS + 5_000);
    expect(pushCalls).toHaveLength(1);
    router.stop();
  });

  it("falls back to immediate mobile push when no desktop ack arrives in 5s", async () => {
    const { repos, parentThread, device, pushCalls, clock, router } = createFixture();
    repos.notificationSettings.patch({ activeDeviceFirst: true });
    repos.threads.patch(parentThread.id, { lastReadAt: 0 });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/a",
      p256dh: "p",
      auth: "a",
      platform: "android",
    });

    router.recordActivity("desktop");
    await router.notifyEvent({
      threadId: parentThread.id,
      kind: "permission_request",
      title: "Need approval",
      body: "Run command",
      eventAt: parentThread.updatedAt + 50,
    });
    expect(pushCalls).toHaveLength(0);

    await clock.advanceBy(DEFAULT_DESKTOP_ACK_TIMEOUT_MS);
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]?.payload.title).toBe("Need approval");
    router.stop();
  });

  it("defers web notification when mobile is active and desktop is stale", async () => {
    const { repos, parentThread, device, events, pushCalls, clock, router } = createFixture();
    repos.notificationSettings.patch({ activeDeviceFirst: true });
    repos.threads.patch(parentThread.id, { lastReadAt: 0 });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/a",
      p256dh: "p",
      auth: "a",
      platform: "android",
    });

    router.recordActivity("desktop");
    await clock.advanceBy(DEFAULT_ACTIVE_WINDOW_MS + 1);
    router.recordActivity("mobile");

    const res = await router.notifyEvent({
      threadId: parentThread.id,
      kind: "error",
      title: "Oops",
      body: "Failed",
      eventAt: parentThread.updatedAt + 50,
    });
    expect(res.mobileSent).toBe(1);
    expect(res.webSent).toBe(false);
    expect(res.deferred).toBe(true);
    expect(pushCalls).toHaveLength(1);
    expect(events).toHaveLength(0);

    await clock.advanceBy(DEFAULT_DEFER_DELAY_MS);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("notification");
    router.stop();
  });

  it("never sends silent dismiss push to Apple endpoints or platform=ios while Android receives it", async () => {
    const { repos, parentThread, device, pushCalls, router } = createFixture();
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://web.push.apple.com/abc123",
      p256dh: "p1",
      auth: "a1",
      platform: "ios",
    });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://custom.relay.example/ios-sub",
      p256dh: "p2",
      auth: "a2",
      platform: "ios",
    });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://fcm.googleapis.com/fcm/send/android-1",
      p256dh: "p3",
      auth: "a3",
      platform: "android",
    });

    const result = await router.markThreadRead(parentThread.id);
    expect(result?.dismissed).toBe(1);
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]?.endpoint).toBe("https://fcm.googleapis.com/fcm/send/android-1");
    expect(pushCalls[0]?.payload).toEqual({
      action: "dismiss",
      tag: `noodlecup-thread-${parentThread.id}`,
    });
    router.stop();
  });

  it("prunes subscriptions returning 404 or 410 and keeps other errors", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const secrets = new Map<string, string>();
    const secretStore: SecretStore = {
      backend: () => "encrypted-file",
      get: async (r) => secrets.get(r) ?? null,
      set: async (r, v) => {
        secrets.set(r, v);
      },
      delete: async (r) => {
        secrets.delete(r);
      },
    };
    const device = repos.pairedDevices.create({
      actorId: "local-user",
      name: "Phone",
      tokenHash: "h",
    });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://push.example/gone-410",
      p256dh: "p",
      auth: "a",
    });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://push.example/missing-404",
      p256dh: "p",
      auth: "a",
    });
    repos.pushSubscriptions.upsert({
      deviceId: device.id,
      endpoint: "https://push.example/temp-500",
      p256dh: "p",
      auth: "a",
    });

    const router = new NotificationRouter({
      repos,
      secretStore,
      broadcast: () => {},
      sendPush: async (sub) => {
        if (sub.endpoint.endsWith("410")) throw Object.assign(new Error("gone"), { statusCode: 410 });
        if (sub.endpoint.endsWith("404")) throw Object.assign(new Error("not found"), { status: 404 });
        throw Object.assign(new Error("server error"), { statusCode: 500 });
      },
    });

    // Global mute must not block sendTest().
    repos.notificationSettings.patch({ defaultLevel: "muted", mobileEnabled: false });
    const stats = await router.sendTest("mobile");
    expect(stats).toEqual({ sent: 0, pruned: 2, failed: 1 });
    expect(repos.pushSubscriptions.listAll().map((s) => s.endpoint)).toEqual([
      "https://push.example/temp-500",
    ]);
    router.stop();
  });

  it("cancels pending timers cleanly on stop()", async () => {
    const { repos, parentThread, clock, router } = createFixture();
    repos.notificationSettings.patch({ activeDeviceFirst: true });
    router.recordActivity("desktop");
    await router.notifyEvent({
      threadId: parentThread.id,
      kind: "turn_complete",
      title: "Done",
      body: "Body",
      eventAt: parentThread.updatedAt + 10,
    });
    expect(clock.pendingCount()).toBe(1);
    router.stop();
    expect(clock.pendingCount()).toBe(0);
  });
});
