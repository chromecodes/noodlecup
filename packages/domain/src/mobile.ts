import { z } from "zod";
import { NotificationLevelSchema, type NotificationLevel } from "./schemas.js";

export { NotificationLevelSchema };
export type { NotificationLevel };

/** Global default notification level (cannot be `"inherit"`). */
export const NotificationSettingLevelSchema = z.enum(["all", "input-only", "muted"]);
export type NotificationSettingLevel = z.infer<typeof NotificationSettingLevelSchema>;

export const DeviceScopeSchema = z.enum(["chat", "permissions", "cancel"]);
export type DeviceScope = z.infer<typeof DeviceScopeSchema>;

export const DEFAULT_DEVICE_SCOPES: readonly DeviceScope[] = [
  "chat",
  "permissions",
  "cancel",
] as const;

function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const HttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isHttpOrHttpsUrl, { message: "Must be a valid http or https URL" });

/** Public paired-device record; never carries `tokenHash`. */
export const PairedDeviceSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  name: z.string(),
  scopes: z.array(DeviceScopeSchema),
  lastSeenAt: z.number().nullable(),
  revokedAt: z.number().nullable(),
  createdAt: z.number(),
});
export type PairedDevice = z.infer<typeof PairedDeviceSchema>;

export const PairingTokenCreateInputSchema = z.object({
  baseUrl: HttpUrlSchema.optional(),
});
export type PairingTokenCreateInput = z.infer<typeof PairingTokenCreateInputSchema>;

export const PairingTokenCreateResultSchema = z.object({
  pairingId: z.string(),
  qrUrl: z.string(),
  pin: z.string().regex(/^\d{6}$/, "PIN must be 6 digits"),
  expiresAt: z.number(),
});
export type PairingTokenCreateResult = z.infer<typeof PairingTokenCreateResultSchema>;

export const PairExchangeInputSchema = z
  .object({
    code: z.string().trim().optional(),
    pin: z.string().trim().optional(),
    deviceName: z.string().trim().min(1).max(120),
  })
  .superRefine((val, ctx) => {
    const hasCode = Boolean(val.code && val.code.length > 0);
    const hasPin = Boolean(val.pin && val.pin.length > 0);
    if (!hasCode && !hasPin) {
      ctx.addIssue({
        code: "custom",
        message: "Either code or pin is required",
        path: ["code"],
      });
    }
    if (hasPin && !/^\d{6}$/.test(val.pin!)) {
      ctx.addIssue({
        code: "custom",
        message: "PIN must be 6 digits",
        path: ["pin"],
      });
    }
  });
export type PairExchangeInput = z.infer<typeof PairExchangeInputSchema>;

export const PairExchangeResultSchema = z.object({
  deviceId: z.string(),
  deviceName: z.string(),
  token: z.string(),
});
export type PairExchangeResult = z.infer<typeof PairExchangeResultSchema>;

export const WsTicketResultSchema = z.object({
  ticket: z.string(),
  expiresAt: z.number(),
});
export type WsTicketResult = z.infer<typeof WsTicketResultSchema>;

export const PushPlatformSchema = z.enum(["ios", "android", "desktop", "other"]);
export type PushPlatform = z.infer<typeof PushPlatformSchema>;

export const PushSubscriptionKeysSchema = z.object({
  p256dh: z.string().min(1),
  auth: z.string().min(1),
});
export type PushSubscriptionKeys = z.infer<typeof PushSubscriptionKeysSchema>;

export const PushSubscriptionInputSchema = z.object({
  endpoint: HttpUrlSchema,
  keys: PushSubscriptionKeysSchema,
  platform: PushPlatformSchema.optional(),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInputSchema>;

export const PushUnsubscribeInputSchema = z.object({
  endpoint: HttpUrlSchema,
});
export type PushUnsubscribeInput = z.infer<typeof PushUnsubscribeInputSchema>;

export const PushPublicKeyResultSchema = z.object({
  publicKey: z.string().min(1),
});
export type PushPublicKeyResult = z.infer<typeof PushPublicKeyResultSchema>;

export const NotificationSettingsSchema = z.object({
  id: z.string(),
  defaultLevel: NotificationSettingLevelSchema,
  childLevel: NotificationLevelSchema,
  webEnabled: z.boolean(),
  mobileEnabled: z.boolean(),
  activeDeviceFirst: z.boolean(),
  updatedAt: z.number(),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

export const PatchNotificationSettingsInputSchema = z.object({
  defaultLevel: NotificationSettingLevelSchema.optional(),
  childLevel: NotificationLevelSchema.optional(),
  webEnabled: z.boolean().optional(),
  mobileEnabled: z.boolean().optional(),
  activeDeviceFirst: z.boolean().optional(),
});
export type PatchNotificationSettingsInput = z.infer<typeof PatchNotificationSettingsInputSchema>;

export const PatchThreadNotificationsInputSchema = z.object({
  level: NotificationLevelSchema,
});
export type PatchThreadNotificationsInput = z.infer<typeof PatchThreadNotificationsInputSchema>;

export const NotificationActivityInputSchema = z.object({
  channel: z.enum(["desktop", "mobile"]),
});
export type NotificationActivityInput = z.infer<typeof NotificationActivityInputSchema>;

export const NotificationTestInputSchema = z.object({
  channel: z.enum(["web", "mobile"]),
});
export type NotificationTestInput = z.infer<typeof NotificationTestInputSchema>;

export const NotificationEventKindSchema = z.enum([
  "permission_request",
  "error",
  "turn_complete",
]);
export type NotificationEventKind = z.infer<typeof NotificationEventKindSchema>;

export const NetworkRecommendedUrlKindSchema = z.enum([
  "tailscale",
  "headscale",
  "lan",
  "loopback",
]);
export type NetworkRecommendedUrlKind = z.infer<typeof NetworkRecommendedUrlKindSchema>;

export const NetworkRecommendedUrlSchema = z.object({
  label: z.string(),
  url: z.string(),
  kind: NetworkRecommendedUrlKindSchema,
  https: z.boolean(),
});
export type NetworkRecommendedUrl = z.infer<typeof NetworkRecommendedUrlSchema>;

export const TailscaleInfoSchema = z.object({
  installed: z.boolean(),
  loggedIn: z.boolean(),
  dnsName: z.string().nullable(),
  httpsEnabled: z.boolean(),
  serveConfigured: z.boolean(),
  suggestedUrl: z.string().nullable(),
  note: z.string().nullable(),
});
export type TailscaleInfo = z.infer<typeof TailscaleInfoSchema>;

export const HeadscaleInfoSchema = z.object({
  configured: z.boolean(),
  mode: z.string(),
  loginServerUrl: z.string().nullable(),
  baseDomain: z.string().nullable(),
  note: z.string().nullable(),
});
export type HeadscaleInfo = z.infer<typeof HeadscaleInfoSchema>;

export const NetworkInfoSchema = z.object({
  lanIps: z.array(z.string()),
  tailscale: TailscaleInfoSchema,
  headscale: HeadscaleInfoSchema,
  recommendedUrls: z.array(NetworkRecommendedUrlSchema),
  port: z.number().int().min(1).max(65535),
});
export type NetworkInfo = z.infer<typeof NetworkInfoSchema>;

/**
 * Resolve effective notification level for a thread:
 * thread override (if not `"inherit"`) -> child default (when `hasParent` and
 * not `"inherit"`) -> global default.
 */
export function resolveEffectiveNotificationLevel(
  threadLevel: NotificationLevel | null | undefined,
  childLevel: NotificationLevel | null | undefined,
  defaultLevel: NotificationSettingLevel,
  hasParent: boolean,
): NotificationSettingLevel {
  if (threadLevel && threadLevel !== "inherit") return threadLevel;
  if (hasParent && childLevel && childLevel !== "inherit") return childLevel;
  return defaultLevel;
}

/** Determine whether a mobile notification should fire for the given event kind. */
export function shouldNotifyForMobileEvent(
  effectiveLevel: NotificationSettingLevel,
  kind: NotificationEventKind,
): boolean {
  if (effectiveLevel === "muted") return false;
  if (effectiveLevel === "input-only") {
    return kind === "permission_request" || kind === "error";
  }
  return true;
}

/** Canonical cross-device notification tag for a thread. */
export function threadNotificationTag(threadId: string): string {
  return `noodlecup-thread-${threadId}`;
}

/**
 * True when `endpoint` targets Apple APNs Web Push (`push.apple.com` or
 * `*.push.apple.com` over HTTPS, tolerating trailing FQDN dot). Returns
 * `false` for invalid or non-HTTPS URLs.
 */
export function isApplePushEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return host === "push.apple.com" || host.endsWith(".push.apple.com");
  } catch {
    return false;
  }
}
