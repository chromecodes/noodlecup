/**
 * Cross-device notification routing & Web Push delivery (Mobile Connect v2).
 *
 * Key invariants:
 * - VAPID private key is generated lazily (ECDSA P-256) and stored strictly in
 *   `SecretStore` (`vapid:private_key` / `vapid:public_key`). It is never logged
 *   or returned by public APIs.
 * - Silent `{ action: "dismiss", tag }` pushes are NEVER sent to Apple APNs
 *   endpoints (`*.push.apple.com` or `platform === "ios"`), because iOS Safari
 *   requires every push to display a visible banner and throttles violations.
 * - Subscriptions returning HTTP 404 or 410 are pruned automatically.
 * - Pending ack and defer timers are cancelled cleanly on `markThreadRead()` and
 *   `stop()`.
 */

import * as webpush from "web-push";
import type { Repositories, PushSubscriptionRecord } from "@noodlecup/db";
import {
  isApplePushEndpoint,
  resolveEffectiveNotificationLevel,
  shouldNotifyForMobileEvent,
  threadNotificationTag,
  type NotificationEventKind,
} from "@noodlecup/domain";
import type { SecretStore } from "../secrets/store.js";

export const VAPID_PRIVATE_REF = "vapid:private_key";
export const VAPID_PUBLIC_REF = "vapid:public_key";
export const DEFAULT_VAPID_SUBJECT = "mailto:noodlecup@example.com";

export const DEFAULT_ACTIVE_WINDOW_MS = 120_000;
export const DEFAULT_DEFER_DELAY_MS = 90_000;
export const DEFAULT_DESKTOP_ACK_TIMEOUT_MS = 5_000;
export const DEFAULT_TITLE_MAX_CHARS = 80;
export const DEFAULT_BODY_MAX_CHARS = 180;

export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  vapid: VapidDetails,
) => Promise<void>;

export type NotificationWsEvent =
  | {
      type: "notification";
      threadId: string;
      title: string;
      body: string;
      kind: NotificationEventKind;
      tag: string;
      requestId?: string;
    }
  | {
      type: "thread_read";
      threadId: string;
      readAt: number;
      tag: string;
    };

export interface NotificationRouterConfig {
  activeWindowMs?: number;
  deferDelayMs?: number;
  desktopAckTimeoutMs?: number;
  titleMaxChars?: number;
  bodyMaxChars?: number;
}

export interface NotificationRouterOptions {
  repos: Repositories;
  secretStore: SecretStore;
  broadcast: (event: NotificationWsEvent) => void;
  sendPush?: PushSender;
  vapidSubject?: string;
  config?: NotificationRouterConfig;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface NotifyEventInput {
  threadId: string;
  kind: NotificationEventKind;
  title: string;
  body: string;
  eventAt?: number;
  requestId?: string;
}

export interface NotifyEventResult {
  webSent: boolean;
  mobileSent: number;
  deferred: boolean;
  pruned: number;
  failed: number;
}

export interface PushBatchResult {
  sent: number;
  pruned: number;
  failed: number;
}

interface DeferEntry {
  threadId: string;
  handle: unknown;
}

interface AckWaiter {
  threadId: string;
  tag: string;
  handle: unknown;
  onAck: () => void;
}

/** Default Web Push sender using per-call `vapidDetails` (no global state) and a 10s timeout. */
export function createWebPushSender(): PushSender {
  return async (sub, payload, vapid) => {
    await webpush.sendNotification(sub, payload, { vapidDetails: vapid, timeout: 10_000 });
  };
}

function defaultSetTimer(fn: () => void, ms: number): unknown {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return handle;
}

function defaultClearTimer(handle: unknown): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
}

function resolveVapidSubject(override?: string): string {
  const candidate = (override ?? process.env.NOODLECUP_VAPID_SUBJECT ?? "").trim();
  if (candidate.startsWith("mailto:")) return candidate;
  if (candidate.startsWith("https://")) {
    try {
      const parsed = new URL(candidate);
      if (parsed.hostname && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
        return candidate;
      }
    } catch {
      /* fall through to default */
    }
  }
  return DEFAULT_VAPID_SUBJECT;
}

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return "…";
  return `${text.slice(0, maxChars - 1)}…`;
}

function isGoneStatusError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const obj = err as { statusCode?: unknown; status?: unknown };
  const code = obj.statusCode ?? obj.status;
  return code === 404 || code === 410;
}

export class NotificationRouter {
  private readonly repos: Repositories;
  private readonly secretStore: SecretStore;
  private readonly broadcast: (event: NotificationWsEvent) => void;
  private readonly sendPush: PushSender;
  private readonly vapidSubject: string;
  private readonly activeWindowMs: number;
  private readonly deferDelayMs: number;
  private readonly desktopAckTimeoutMs: number;
  private readonly titleMaxChars: number;
  private readonly bodyMaxChars: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private vapidPromise: Promise<{ publicKey: string; privateKey: string }> | null = null;
  private readonly lastActiveByChannel = new Map<"desktop" | "mobile", number>();
  private readonly deferEntries = new Set<DeferEntry>();
  private readonly ackWaiters = new Set<AckWaiter>();
  private stopped = false;

  constructor(opts: NotificationRouterOptions) {
    this.repos = opts.repos;
    this.secretStore = opts.secretStore;
    this.broadcast = opts.broadcast;
    this.sendPush = opts.sendPush ?? createWebPushSender();
    this.vapidSubject = resolveVapidSubject(opts.vapidSubject);
    this.activeWindowMs = opts.config?.activeWindowMs ?? DEFAULT_ACTIVE_WINDOW_MS;
    this.deferDelayMs = opts.config?.deferDelayMs ?? DEFAULT_DEFER_DELAY_MS;
    this.desktopAckTimeoutMs = opts.config?.desktopAckTimeoutMs ?? DEFAULT_DESKTOP_ACK_TIMEOUT_MS;
    this.titleMaxChars = opts.config?.titleMaxChars ?? DEFAULT_TITLE_MAX_CHARS;
    this.bodyMaxChars = opts.config?.bodyMaxChars ?? DEFAULT_BODY_MAX_CHARS;
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? defaultSetTimer;
    this.clearTimer = opts.clearTimer ?? defaultClearTimer;
  }

  /** Lazily generate or load ECDSA P-256 VAPID keys strictly via `SecretStore`. */
  async ensureVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
    if (!this.vapidPromise) {
      this.vapidPromise = (async () => {
        const [existingPublic, existingPrivate] = await Promise.all([
          this.secretStore.get(VAPID_PUBLIC_REF),
          this.secretStore.get(VAPID_PRIVATE_REF),
        ]);
        if (existingPublic && existingPrivate) {
          return { publicKey: existingPublic, privateKey: existingPrivate };
        }
        const generated = webpush.generateVAPIDKeys();
        await Promise.all([
          this.secretStore.set(VAPID_PUBLIC_REF, generated.publicKey),
          this.secretStore.set(VAPID_PRIVATE_REF, generated.privateKey),
        ]);
        return { publicKey: generated.publicKey, privateKey: generated.privateKey };
      })().catch((err) => {
        this.vapidPromise = null;
        throw err;
      });
    }
    return this.vapidPromise;
  }

  async getPublicKey(): Promise<string> {
    const { publicKey } = await this.ensureVapidKeys();
    return publicKey;
  }

  recordActivity(channel: "desktop" | "mobile", _key?: string): void {
    this.lastActiveByChannel.set(channel, this.now());
  }

  private isChannelActive(channel: "desktop" | "mobile"): boolean {
    const last = this.lastActiveByChannel.get(channel);
    if (last === undefined) return false;
    return this.now() - last <= this.activeWindowMs;
  }

  ackNotification(tag: string): number {
    let acked = 0;
    for (const waiter of [...this.ackWaiters]) {
      if (waiter.tag !== tag) continue;
      this.ackWaiters.delete(waiter);
      this.clearTimer(waiter.handle);
      acked += 1;
      waiter.onAck();
    }
    return acked;
  }

  async notifyEvent(input: NotifyEventInput): Promise<NotifyEventResult> {
    if (this.stopped) {
      return { webSent: false, mobileSent: 0, deferred: false, pruned: 0, failed: 0 };
    }
    const thread = this.repos.threads.get(input.threadId);
    if (!thread) {
      return { webSent: false, mobileSent: 0, deferred: false, pruned: 0, failed: 0 };
    }
    const settings = this.repos.notificationSettings.get();
    const effectiveLevel = resolveEffectiveNotificationLevel(
      thread.notificationLevel,
      settings.childLevel,
      settings.defaultLevel,
      Boolean(thread.parentThreadId),
    );
    if (!shouldNotifyForMobileEvent(effectiveLevel, input.kind)) {
      return { webSent: false, mobileSent: 0, deferred: false, pruned: 0, failed: 0 };
    }

    const eventAt = input.eventAt ?? thread.updatedAt;
    const title = truncateText(input.title, this.titleMaxChars);
    const body = truncateText(input.body, this.bodyMaxChars);
    const tag = threadNotificationTag(thread.id);
    const webEvent: NotificationWsEvent = {
      type: "notification",
      threadId: thread.id,
      title,
      body,
      kind: input.kind,
      tag,
      ...(input.requestId ? { requestId: input.requestId } : {}),
    };
    const pushPayload = JSON.stringify({
      title,
      body,
      tag,
      threadId: thread.id,
      kind: input.kind,
      url: `/threads/${encodeURIComponent(thread.id)}`,
      ...(input.requestId ? { requestId: input.requestId } : {}),
    });

    if (!settings.activeDeviceFirst) {
      let webSent = false;
      if (settings.webEnabled) {
        this.broadcast(webEvent);
        webSent = true;
      }
      const pushStats = settings.mobileEnabled
        ? await this.deliverPushBatch(this.repos.pushSubscriptions.listAll(), pushPayload)
        : { sent: 0, pruned: 0, failed: 0 };
      return {
        webSent,
        mobileSent: pushStats.sent,
        deferred: false,
        pruned: pushStats.pruned,
        failed: pushStats.failed,
      };
    }

    const desktopActive = this.isChannelActive("desktop");
    const mobileActive = this.isChannelActive("mobile");

    // Active desktop: emit WS immediately, wait for 5s desktop ack; ack -> defer mobile 90s, timeout -> send mobile now.
    if (desktopActive && settings.webEnabled) {
      this.broadcast(webEvent);
      if (!settings.mobileEnabled) {
        return { webSent: true, mobileSent: 0, deferred: false, pruned: 0, failed: 0 };
      }
      this.waitForDesktopAck(thread.id, tag, () => {
        this.scheduleDefer(thread.id, () => {
          void this.deliverDeferredMobile(thread.id, eventAt, input.kind, pushPayload);
        });
      }, () => {
        void this.deliverDeferredMobile(thread.id, eventAt, input.kind, pushPayload);
      });
      return { webSent: true, mobileSent: 0, deferred: true, pruned: 0, failed: 0 };
    }

    // Active mobile (desktop inactive): push mobile immediately, defer web 90s.
    if (mobileActive && !desktopActive && settings.mobileEnabled) {
      const pushStats = await this.deliverPushBatch(
        this.repos.pushSubscriptions.listAll(),
        pushPayload,
      );
      if (settings.webEnabled) {
        this.scheduleDefer(thread.id, () => {
          this.deliverDeferredWeb(thread.id, eventAt, input.kind, webEvent);
        });
      }
      return {
        webSent: false,
        mobileSent: pushStats.sent,
        deferred: settings.webEnabled,
        pruned: pushStats.pruned,
        failed: pushStats.failed,
      };
    }

    // Neither active (or active channel disabled): send immediately to all enabled channels.
    let webSent = false;
    if (settings.webEnabled) {
      this.broadcast(webEvent);
      webSent = true;
    }
    const pushStats = settings.mobileEnabled
      ? await this.deliverPushBatch(this.repos.pushSubscriptions.listAll(), pushPayload)
      : { sent: 0, pruned: 0, failed: 0 };
    return {
      webSent,
      mobileSent: pushStats.sent,
      deferred: false,
      pruned: pushStats.pruned,
      failed: pushStats.failed,
    };
  }

  /**
   * Mark a thread read, cancel pending ack/defer timers, notify all WS clients,
   * and send silent dismiss pushes strictly to non-Apple endpoints.
   */
  async markThreadRead(
    threadId: string,
    readAt?: number,
  ): Promise<{
    thread: ReturnType<Repositories["threads"]["patch"]>;
    readAt: number;
    dismissed: number;
    pruned: number;
    failed: number;
  } | null> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) return null;
    const ts = Math.max(readAt ?? this.now(), thread.updatedAt);
    const updated = this.repos.threads.patch(threadId, { lastReadAt: ts });
    const effectiveReadAt = updated?.lastReadAt ?? ts;

    this.cancelPendingForThread(threadId);
    const tag = threadNotificationTag(threadId);
    this.broadcast({ type: "thread_read", threadId, readAt: effectiveReadAt, tag });

    const nonAppleSubs = this.repos.pushSubscriptions
      .listAll()
      .filter((sub) => !isApplePushEndpoint(sub.endpoint) && sub.platform !== "ios");
    const dismissPayload = JSON.stringify({
      action: "dismiss",
      tag,
    });
    const pushStats = await this.deliverPushBatch(nonAppleSubs, dismissPayload);
    return {
      thread: updated,
      readAt: effectiveReadAt,
      dismissed: pushStats.sent,
      pruned: pushStats.pruned,
      failed: pushStats.failed,
    };
  }

  /** Send a test notification bypassing mute/defer settings. */
  async sendTest(channel: "web" | "mobile"): Promise<PushBatchResult> {
    if (channel === "web") {
      this.broadcast({
        type: "notification",
        threadId: "test",
        title: "Noodlecup test notification",
        body: "Desktop notifications are working.",
        kind: "turn_complete",
        tag: "noodlecup-test",
      });
      return { sent: 1, pruned: 0, failed: 0 };
    }
    const payload = JSON.stringify({
      title: "Noodlecup test notification",
      body: "Mobile push notifications are working.",
      tag: "noodlecup-test",
      threadId: "test",
      kind: "turn_complete",
      url: "/",
    });
    return this.deliverPushBatch(this.repos.pushSubscriptions.listAll(), payload);
  }

  stop(): void {
    this.stopped = true;
    for (const entry of this.deferEntries) {
      this.clearTimer(entry.handle);
    }
    this.deferEntries.clear();
    for (const waiter of this.ackWaiters) {
      this.clearTimer(waiter.handle);
    }
    this.ackWaiters.clear();
  }

  private waitForDesktopAck(
    threadId: string,
    tag: string,
    onAck: () => void,
    onTimeout: () => void,
  ): void {
    // Replace any existing pending waiter for the same thread tag so ack/timeout never stacks duplicates.
    for (const existing of [...this.ackWaiters]) {
      if (existing.threadId === threadId && existing.tag === tag) {
        this.ackWaiters.delete(existing);
        this.clearTimer(existing.handle);
      }
    }
    const waiter: AckWaiter = {
      threadId,
      tag,
      handle: null,
      onAck,
    };
    waiter.handle = this.setTimer(() => {
      if (!this.ackWaiters.delete(waiter) || this.stopped) return;
      onTimeout();
    }, this.desktopAckTimeoutMs);
    this.ackWaiters.add(waiter);
  }

  private scheduleDefer(threadId: string, fn: () => void): void {
    // Keep at most one pending defer timer per thread to avoid duplicate pushes.
    for (const existing of [...this.deferEntries]) {
      if (existing.threadId === threadId) {
        this.deferEntries.delete(existing);
        this.clearTimer(existing.handle);
      }
    }
    const entry: DeferEntry = { threadId, handle: null };
    entry.handle = this.setTimer(() => {
      if (!this.deferEntries.delete(entry) || this.stopped) return;
      fn();
    }, this.deferDelayMs);
    this.deferEntries.add(entry);
  }

  private cancelPendingForThread(threadId: string): void {
    const tag = threadNotificationTag(threadId);
    for (const entry of [...this.deferEntries]) {
      if (entry.threadId !== threadId) continue;
      this.deferEntries.delete(entry);
      this.clearTimer(entry.handle);
    }
    for (const waiter of [...this.ackWaiters]) {
      if (waiter.threadId !== threadId && waiter.tag !== tag) continue;
      this.ackWaiters.delete(waiter);
      this.clearTimer(waiter.handle);
    }
  }

  private canStillDeliver(
    threadId: string,
    eventAt: number,
    kind: NotificationEventKind,
    channel: "web" | "mobile",
  ): boolean {
    if (this.stopped) return false;
    const thread = this.repos.threads.get(threadId);
    if (!thread) return false;
    if ((thread.lastReadAt ?? 0) >= eventAt) return false;
    const settings = this.repos.notificationSettings.get();
    if (channel === "web" && !settings.webEnabled) return false;
    if (channel === "mobile" && !settings.mobileEnabled) return false;
    const effectiveLevel = resolveEffectiveNotificationLevel(
      thread.notificationLevel,
      settings.childLevel,
      settings.defaultLevel,
      Boolean(thread.parentThreadId),
    );
    return shouldNotifyForMobileEvent(effectiveLevel, kind);
  }

  private deliverDeferredWeb(
    threadId: string,
    eventAt: number,
    kind: NotificationEventKind,
    webEvent: NotificationWsEvent,
  ): void {
    if (!this.canStillDeliver(threadId, eventAt, kind, "web")) return;
    this.broadcast(webEvent);
  }

  private async deliverDeferredMobile(
    threadId: string,
    eventAt: number,
    kind: NotificationEventKind,
    pushPayload: string,
  ): Promise<void> {
    if (!this.canStillDeliver(threadId, eventAt, kind, "mobile")) return;
    await this.deliverPushBatch(this.repos.pushSubscriptions.listAll(), pushPayload);
  }

  private async deliverPushBatch(
    subs: readonly PushSubscriptionRecord[],
    payload: string,
  ): Promise<PushBatchResult> {
    if (subs.length === 0) return { sent: 0, pruned: 0, failed: 0 };
    const { publicKey, privateKey } = await this.ensureVapidKeys();
    const vapid: VapidDetails = { subject: this.vapidSubject, publicKey, privateKey };
    let sent = 0;
    let pruned = 0;
    let failed = 0;

    for (const sub of subs) {
      try {
        await this.sendPush(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          vapid,
        );
        sent += 1;
        try {
          this.repos.pushSubscriptions.touchLastSeen(sub.endpoint, this.now());
        } catch {
          /* best-effort timestamp */
        }
      } catch (err) {
        if (isGoneStatusError(err)) {
          this.repos.pushSubscriptions.deleteByEndpoint(sub.endpoint);
          pruned += 1;
        } else {
          failed += 1;
        }
      }
    }
    return { sent, pruned, failed };
  }
}
