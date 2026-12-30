import type { NotificationLevel, ThreadRecord, ThreadStatus } from "@noodlecup/domain";

/**
 * Notification policy helpers (blueprint §4.7). Pure decision functions live
 * here and are unit-tested; the thin browser wrappers only touch
 * `window.Notification` and NEVER request permission implicitly — callers
 * must invoke `requestNotificationPermission()` from an explicit user gesture
 * (e.g. choosing a non-muted level in the ThreadMenu).
 */

/** What happened on a background thread. */
export type AgentNotificationKind = "completed" | "errored" | "needs-input";

/** Levels that surface completion/error notifications. */
const COMPLETION_LEVELS: readonly NotificationLevel[] = ["inherit", "all"];

/** `null`/undefined normalize to the product default (`inherit`). */
export function resolveNotificationLevel(level: NotificationLevel | null | undefined): NotificationLevel {
  return level ?? "inherit";
}

/**
 * Whether an event kind should surface for a thread's notification level:
 * - `muted` → never
 * - `input-only` → only `needs-input`
 * - `all` / `inherit` → `completed` + `errored`
 */
export function shouldNotify(
  level: NotificationLevel | null | undefined,
  kind: AgentNotificationKind,
): boolean {
  const resolved = resolveNotificationLevel(level);
  if (resolved === "muted") return false;
  if (resolved === "input-only") return kind === "needs-input";
  return COMPLETION_LEVELS.includes(resolved) && (kind === "completed" || kind === "errored");
}

/** True when the browser exposes the Notification constructor. */
export function isNotificationSupported(): boolean {
  return typeof window !== "undefined" && typeof window.Notification !== "undefined";
}

/** Current permission state, or `"unsupported"` outside browsers. */
export function notificationPermission(): NotificationPermission | "unsupported" {
  if (!isNotificationSupported()) return "unsupported";
  return window.Notification.permission;
}

/**
 * Request browser notification permission. CALL ONLY FROM AN EXPLICIT USER
 * GESTURE (a click/toggle) — never on mount, never in an effect. Resolves
 * the resulting permission (or `"unsupported"`); never throws.
 */
export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!isNotificationSupported()) return "unsupported";
  try {
    return await window.Notification.requestPermission();
  } catch {
    return notificationPermission();
  }
}

/**
 * Show a desktop notification. Returns false (without throwing) when the
 * API is unsupported, permission is not granted, or the constructor fails.
 */
export function showAgentNotification(title: string, body: string, tag?: string): boolean {
  if (!isNotificationSupported()) return false;
  if (window.Notification.permission !== "granted") return false;
  try {
    new window.Notification(title, tag ? { body, tag } : { body });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure notification decision for a thread status transition (Bug 8).
 * Returns the notification kind (`"completed"` / `"errored"`) when a thread
 * transitions from `"running"` to a terminal state outside the focused active
 * thread and its notification level allows it; otherwise `null`.
 */
export function shouldNotifyForTransition(
  prevStatus: ThreadStatus | undefined,
  thread: Pick<ThreadRecord, "id" | "status" | "notificationLevel">,
  activeThreadId: string | null,
  windowFocused: boolean,
): AgentNotificationKind | null {
  if (prevStatus !== "running" || thread.status === "running") return null;
  if (thread.id === activeThreadId && windowFocused) return null;
  const kind: AgentNotificationKind = thread.status === "error" ? "errored" : "completed";
  return shouldNotify(thread.notificationLevel, kind) ? kind : null;
}
