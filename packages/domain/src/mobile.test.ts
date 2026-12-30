import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEVICE_SCOPES,
  DeviceScopeSchema,
  NetworkInfoSchema,
  NotificationActivityInputSchema,
  NotificationEventKindSchema,
  NotificationLevelSchema,
  NotificationSettingLevelSchema,
  NotificationSettingsSchema,
  NotificationTestInputSchema,
  PairExchangeInputSchema,
  PairExchangeResultSchema,
  PairedDeviceSchema,
  PairingTokenCreateInputSchema,
  PairingTokenCreateResultSchema,
  PatchNotificationSettingsInputSchema,
  PatchThreadNotificationsInputSchema,
  PushPlatformSchema,
  PushPublicKeyResultSchema,
  PushSubscriptionInputSchema,
  PushUnsubscribeInputSchema,
  WsTicketResultSchema,
  isApplePushEndpoint,
  resolveEffectiveNotificationLevel,
  shouldNotifyForMobileEvent,
} from "./mobile.js";

describe("mobile domain schemas", () => {
  it("re-exports NotificationLevelSchema and defines NotificationSettingLevelSchema", () => {
    expect(NotificationLevelSchema.options).toEqual(["inherit", "all", "input-only", "muted"]);
    expect(NotificationSettingLevelSchema.options).toEqual(["all", "input-only", "muted"]);
    expect(() => NotificationSettingLevelSchema.parse("inherit")).toThrow();
  });

  it("validates device scopes and strips tokenHash from PairedDeviceSchema", () => {
    expect(DEFAULT_DEVICE_SCOPES).toEqual(["chat", "permissions", "cancel"]);
    expect(DeviceScopeSchema.parse("permissions")).toBe("permissions");
    expect(() => DeviceScopeSchema.parse("admin")).toThrow();

    const parsed = PairedDeviceSchema.parse({
      id: "dev_1",
      actorId: "local-user",
      name: "Phone",
      scopes: ["chat", "permissions"],
      lastSeenAt: null,
      revokedAt: null,
      createdAt: 1000,
      tokenHash: "secret-should-never-leak",
    });
    expect("tokenHash" in parsed).toBe(false);
    expect(parsed.name).toBe("Phone");
  });

  it("validates pairing token creation and exchange payloads", () => {
    expect(PairingTokenCreateInputSchema.parse({})).toEqual({});
    expect(PairingTokenCreateInputSchema.parse({ baseUrl: "https://box.tail.ts.net" })).toEqual({
      baseUrl: "https://box.tail.ts.net",
    });
    expect(() => PairingTokenCreateInputSchema.parse({ baseUrl: "javascript:alert(1)" })).toThrow();
    expect(() => PairingTokenCreateInputSchema.parse({ baseUrl: "not-a-url" })).toThrow();

    expect(
      PairingTokenCreateResultSchema.parse({
        pairingId: "pair_1",
        qrUrl: "https://box.tail.ts.net/pair#code=abc",
        pin: "012345",
        expiresAt: 9999,
      }).pin,
    ).toBe("012345");
    expect(() =>
      PairingTokenCreateResultSchema.parse({
        pairingId: "pair_1",
        qrUrl: "https://box.tail.ts.net/pair#code=abc",
        pin: "12345",
        expiresAt: 9999,
      }),
    ).toThrow();

    expect(
      PairExchangeInputSchema.parse({ code: "secret-code", deviceName: "iPhone" }).code,
    ).toBe("secret-code");
    expect(
      PairExchangeInputSchema.parse({ code: "", pin: "654321", deviceName: "Pixel" }).pin,
    ).toBe("654321");
    expect(() => PairExchangeInputSchema.parse({ deviceName: "NoCreds" })).toThrow();
    expect(() =>
      PairExchangeInputSchema.parse({ code: "   ", pin: "   ", deviceName: "BlankCreds" }),
    ).toThrow();
    expect(() =>
      PairExchangeInputSchema.parse({ pin: "12ab56", deviceName: "BadPin" }),
    ).toThrow();
    expect(() =>
      PairExchangeInputSchema.parse({ code: "ok", pin: "123", deviceName: "ShortPin" }),
    ).toThrow();
    expect(() => PairExchangeInputSchema.parse({ code: "ok", deviceName: "  " })).toThrow();

    expect(
      PairExchangeResultSchema.parse({
        deviceId: "dev_1",
        deviceName: "Phone",
        token: "tok",
      }).deviceId,
    ).toBe("dev_1");
    expect(WsTicketResultSchema.parse({ ticket: "t1", expiresAt: 2000 }).ticket).toBe("t1");
  });

  it("validates push subscription, notification settings, and network info schemas", () => {
    expect(PushPlatformSchema.parse("ios")).toBe("ios");
    expect(() => PushPlatformSchema.parse("blackberry")).toThrow();

    expect(
      PushSubscriptionInputSchema.parse({
        endpoint: "https://web.push.apple.com/abc",
        keys: { p256dh: "k1", auth: "a1" },
        platform: "ios",
      }).platform,
    ).toBe("ios");
    expect(() =>
      PushSubscriptionInputSchema.parse({
        endpoint: "ftp://example.com/push",
        keys: { p256dh: "k1", auth: "a1" },
      }),
    ).toThrow();
    expect(() =>
      PushSubscriptionInputSchema.parse({
        endpoint: "https://example.com/push",
        keys: { p256dh: "", auth: "a1" },
      }),
    ).toThrow();

    expect(
      PushUnsubscribeInputSchema.parse({ endpoint: "https://fcm.googleapis.com/fcm/send/1" })
        .endpoint,
    ).toContain("fcm.googleapis.com");
    expect(() => PushUnsubscribeInputSchema.parse({ endpoint: "bad" })).toThrow();
    expect(PushPublicKeyResultSchema.parse({ publicKey: "pk" }).publicKey).toBe("pk");

    const settings = NotificationSettingsSchema.parse({
      id: "default",
      defaultLevel: "all",
      childLevel: "input-only",
      webEnabled: true,
      mobileEnabled: true,
      activeDeviceFirst: false,
      updatedAt: 10,
    });
    expect(settings.defaultLevel).toBe("all");
    expect(() =>
      PatchNotificationSettingsInputSchema.parse({ defaultLevel: "inherit" }),
    ).toThrow();
    expect(
      PatchNotificationSettingsInputSchema.parse({ activeDeviceFirst: true }).activeDeviceFirst,
    ).toBe(true);
    expect(PatchThreadNotificationsInputSchema.parse({ level: "inherit" }).level).toBe("inherit");
    expect(NotificationActivityInputSchema.parse({ channel: "desktop" }).channel).toBe("desktop");
    expect(NotificationTestInputSchema.parse({ channel: "mobile" }).channel).toBe("mobile");
    expect(NotificationEventKindSchema.options).toEqual([
      "permission_request",
      "error",
      "turn_complete",
    ]);

    const net = NetworkInfoSchema.parse({
      lanIps: ["192.168.1.10"],
      tailscale: {
        installed: true,
        loggedIn: true,
        dnsName: "dev.tail.ts.net",
        httpsEnabled: true,
        serveConfigured: true,
        suggestedUrl: "https://dev.tail.ts.net",
        note: null,
      },
      headscale: {
        configured: false,
        mode: "local_only",
        loginServerUrl: null,
        baseDomain: null,
        note: null,
      },
      recommendedUrls: [
        {
          label: "Tailscale HTTPS",
          url: "https://dev.tail.ts.net",
          kind: "tailscale",
          https: true,
        },
      ],
      port: 4317,
    });
    expect(net.port).toBe(4317);
    expect(() => NetworkInfoSchema.parse({ ...net, port: 0 })).toThrow();
  });

  it("resolves effective notification levels properly", () => {
    expect(resolveEffectiveNotificationLevel("muted", "all", "all", true)).toBe("muted");
    expect(resolveEffectiveNotificationLevel("all", "muted", "muted", false)).toBe("all");
    expect(resolveEffectiveNotificationLevel("inherit", "input-only", "all", true)).toBe(
      "input-only",
    );
    expect(resolveEffectiveNotificationLevel(null, "input-only", "all", true)).toBe("input-only");
    expect(resolveEffectiveNotificationLevel("inherit", "input-only", "all", false)).toBe("all");
    expect(resolveEffectiveNotificationLevel("inherit", "inherit", "muted", true)).toBe("muted");
    expect(resolveEffectiveNotificationLevel(undefined, null, "input-only", true)).toBe(
      "input-only",
    );
  });

  it("filters mobile events by effective notification level", () => {
    expect(shouldNotifyForMobileEvent("all", "permission_request")).toBe(true);
    expect(shouldNotifyForMobileEvent("all", "error")).toBe(true);
    expect(shouldNotifyForMobileEvent("all", "turn_complete")).toBe(true);

    expect(shouldNotifyForMobileEvent("input-only", "permission_request")).toBe(true);
    expect(shouldNotifyForMobileEvent("input-only", "error")).toBe(true);
    expect(shouldNotifyForMobileEvent("input-only", "turn_complete")).toBe(false);

    expect(shouldNotifyForMobileEvent("muted", "permission_request")).toBe(false);
    expect(shouldNotifyForMobileEvent("muted", "error")).toBe(false);
    expect(shouldNotifyForMobileEvent("muted", "turn_complete")).toBe(false);
  });

  it("detects Apple APNs push endpoints safely", () => {
    expect(isApplePushEndpoint("https://web.push.apple.com/QHx/token")).toBe(true);
    expect(isApplePushEndpoint("https://us-east-1.push.apple.com/v1/send")).toBe(true);
    expect(isApplePushEndpoint("https://push.apple.com/token")).toBe(true);
    expect(isApplePushEndpoint("https://web.push.apple.com./token")).toBe(true);
    expect(isApplePushEndpoint("HTTPS://WEB.PUSH.APPLE.COM/abc")).toBe(true);
    expect(isApplePushEndpoint("http://web.push.apple.com/token")).toBe(false);

    expect(isApplePushEndpoint("https://fcm.googleapis.com/fcm/send/123")).toBe(false);
    expect(isApplePushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(
      false,
    );
    expect(isApplePushEndpoint("https://evil-push.apple.com/x")).toBe(false);
    expect(isApplePushEndpoint("https://web.push.apple.com.evil.example/x")).toBe(false);
    expect(isApplePushEndpoint("not a valid url")).toBe(false);
    expect(isApplePushEndpoint("")).toBe(false);
  });
});
