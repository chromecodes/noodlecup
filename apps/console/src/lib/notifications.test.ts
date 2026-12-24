import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isNotificationSupported,
  notificationPermission,
  requestNotificationPermission,
  resolveNotificationLevel,
  shouldNotify,
  showAgentNotification,
} from "./notifications.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveNotificationLevel", () => {
  it("normalizes null/undefined to inherit", () => {
    expect(resolveNotificationLevel(null)).toBe("inherit");
    expect(resolveNotificationLevel(undefined)).toBe("inherit");
    expect(resolveNotificationLevel("muted")).toBe("muted");
  });
});

describe("shouldNotify", () => {
  it("muted never notifies", () => {
    expect(shouldNotify("muted", "completed")).toBe(false);
    expect(shouldNotify("muted", "errored")).toBe(false);
    expect(shouldNotify("muted", "needs-input")).toBe(false);
  });

  it("input-only notifies only for needs-input", () => {
    expect(shouldNotify("input-only", "needs-input")).toBe(true);
    expect(shouldNotify("input-only", "completed")).toBe(false);
    expect(shouldNotify("input-only", "errored")).toBe(false);
  });

  it("all and inherit notify for completed + errored", () => {
    for (const level of ["all", "inherit", null, undefined] as const) {
      expect(shouldNotify(level, "completed")).toBe(true);
      expect(shouldNotify(level, "errored")).toBe(true);
      expect(shouldNotify(level, "needs-input")).toBe(false);
    }
  });
});

describe("browser wrappers", () => {
  it("reports unsupported outside a browser", () => {
    vi.stubGlobal("window", undefined);
    expect(isNotificationSupported()).toBe(false);
    expect(notificationPermission()).toBe("unsupported");
    expect(showAgentNotification("x", "y")).toBe(false);
  });

  it("requestPermission only runs through the explicit wrapper", async () => {
    const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
    vi.stubGlobal("window", { Notification: Object.assign(function () {}, { permission: "default", requestPermission }) });
    expect(isNotificationSupported()).toBe(true);
    expect(notificationPermission()).toBe("default");
    // Showing is a no-op until granted.
    expect(showAgentNotification("hi", "there")).toBe(false);
    await expect(requestNotificationPermission()).resolves.toBe("granted");
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("shows a notification only when permission is granted", () => {
    const ctor = vi.fn();
    vi.stubGlobal("window", { Notification: Object.assign(ctor, { permission: "granted", requestPermission: async () => "granted" }) });
    expect(showAgentNotification("Done", "Thread finished")).toBe(true);
    expect(ctor).toHaveBeenCalledWith("Done", { body: "Thread finished" });
  });

  it("never throws when the constructor fails", () => {
    vi.stubGlobal("window", {
      Notification: Object.assign(function () { throw new Error("nope"); }, { permission: "granted" }),
    });
    expect(showAgentNotification("x", "y")).toBe(false);
  });

  it("requestPermission degrades when the API rejects", async () => {
    vi.stubGlobal("window", {
      Notification: Object.assign(function () {}, {
        permission: "denied",
        requestPermission: async () => { throw new Error("blocked"); },
      }),
    });
    await expect(requestNotificationPermission()).resolves.toBe("denied");
  });
});
