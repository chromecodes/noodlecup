import { describe, expect, it } from "vitest";
import {
  MOBILE_BREAKPOINT_PX,
  detectPushPlatform,
  extractThreadIdFromPath,
  formatCountdown,
  formatRelativeSeen,
  groupThreadsForMobileInbox,
  isApplePushEndpoint,
  isInsecureRemoteContext,
  isIosUserAgent,
  isStandaloneDisplay,
  normalizePairPath,
  parsePairCodeFromHash,
  sanitizeInternalNavUrl,
  shouldUseMobileShell,
  urlBase64ToUint8Array,
  type MobileThreadLike,
} from "./mobile.js";

describe("shouldUseMobileShell", () => {
  it("uses MOBILE_BREAKPOINT_PX when no view override is provided", () => {
    expect(MOBILE_BREAKPOINT_PX).toBe(768);
    expect(shouldUseMobileShell(390)).toBe(true);
    expect(shouldUseMobileShell(767)).toBe(true);
    expect(shouldUseMobileShell(768)).toBe(false);
    expect(shouldUseMobileShell(1440)).toBe(false);
  });

  it("honors ?view=mobile and ?view=desktop overrides", () => {
    expect(shouldUseMobileShell(1440, "?view=mobile")).toBe(true);
    expect(shouldUseMobileShell(390, "?view=desktop")).toBe(false);
    expect(shouldUseMobileShell(1024, "?foo=1&view=mobile")).toBe(true);
    expect(shouldUseMobileShell(500, "?foo=1&view=desktop")).toBe(false);
  });

  it("falls back to width check for unknown view values", () => {
    expect(shouldUseMobileShell(500, "?view=tablet")).toBe(true);
    expect(shouldUseMobileShell(1000, "?view=tablet")).toBe(false);
  });
});

describe("parsePairCodeFromHash", () => {
  it("extracts and decodes #code values", () => {
    expect(parsePairCodeFromHash("#code=abc123")).toBe("abc123");
    expect(parsePairCodeFromHash("code=abc123")).toBe("abc123");
    expect(parsePairCodeFromHash("#foo=1&code=tok%2B%2F%3D&bar=2")).toBe("tok+/=");
  });

  it("returns empty string for missing, empty, or malformed hash encodings", () => {
    expect(parsePairCodeFromHash("")).toBe("");
    expect(parsePairCodeFromHash("#")).toBe("");
    expect(parsePairCodeFromHash("#other=xyz")).toBe("");
    expect(parsePairCodeFromHash("#code=")).toBe("");
    expect(parsePairCodeFromHash("#code=%E0%A4%A")).toBe("");
    expect(parsePairCodeFromHash("#flagonly")).toBe("");
  });
});

describe("isInsecureRemoteContext", () => {
  it("treats HTTPS as secure regardless of hostname", () => {
    expect(isInsecureRemoteContext("https:", "phone.tailnet.ts.net")).toBe(false);
    expect(isInsecureRemoteContext("https:", "192.168.1.25")).toBe(false);
    expect(isInsecureRemoteContext("HTTPS:", "example.com")).toBe(false);
  });

  it("treats loopback HTTP hosts as safe local contexts", () => {
    expect(isInsecureRemoteContext("http:", "localhost")).toBe(false);
    expect(isInsecureRemoteContext("http:", "127.0.0.1")).toBe(false);
    expect(isInsecureRemoteContext("http:", "::1")).toBe(false);
    expect(isInsecureRemoteContext("http:", "[::1]")).toBe(false);
    expect(isInsecureRemoteContext("http:", "LOCALHOST")).toBe(false);
  });

  it("flags HTTP on non-loopback hosts as insecure", () => {
    expect(isInsecureRemoteContext("http:", "192.168.1.10")).toBe(true);
    expect(isInsecureRemoteContext("http:", "desktop.local")).toBe(true);
    expect(isInsecureRemoteContext("http:", "100.64.0.1")).toBe(true);
    expect(isInsecureRemoteContext("http:", "")).toBe(true);
  });
});

describe("isIosUserAgent and detectPushPlatform", () => {
  const iphoneUa =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
  const ipadDesktopUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
  const androidUa =
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const linuxDesktopUa =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const windowsDesktopUa =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  it("detects iPhone, iPad, iPod, and touch-enabled iPadOS MacIntel", () => {
    expect(isIosUserAgent(iphoneUa)).toBe(true);
    expect(isIosUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe(true);
    expect(isIosUserAgent("Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)")).toBe(true);
    expect(isIosUserAgent(ipadDesktopUa, 5)).toBe(true);
    expect(isIosUserAgent(ipadDesktopUa, 0)).toBe(false);
    expect(isIosUserAgent(androidUa)).toBe(false);
  });

  it("classifies push platforms without confusing mobile UAs for desktop", () => {
    expect(detectPushPlatform(iphoneUa)).toBe("ios");
    expect(detectPushPlatform(ipadDesktopUa, 5)).toBe("ios");
    expect(detectPushPlatform(androidUa)).toBe("android");
    expect(detectPushPlatform(linuxDesktopUa)).toBe("desktop");
    expect(detectPushPlatform(windowsDesktopUa)).toBe("desktop");
    expect(detectPushPlatform(ipadDesktopUa, 0)).toBe("desktop");
    expect(detectPushPlatform("CustomClient/1.0")).toBe("other");
  });
});

describe("isStandaloneDisplay", () => {
  it("returns true when either matchMedia or navigator.standalone is true", () => {
    expect(isStandaloneDisplay(true, false)).toBe(true);
    expect(isStandaloneDisplay(false, true)).toBe(true);
    expect(isStandaloneDisplay(true, true)).toBe(true);
    expect(isStandaloneDisplay(false, false)).toBe(false);
    expect(isStandaloneDisplay(false)).toBe(false);
  });
});

describe("urlBase64ToUint8Array", () => {
  it("round-trips bytes including - and _ characters without padding", () => {
    const original = new Uint8Array([0, 1, 2, 62, 63, 250, 251, 254, 255]);
    const b64url = Buffer.from(original)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const decoded = urlBase64ToUint8Array(b64url);
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(decoded.buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(decoded)).toEqual(Array.from(original));
  });

  it("accepts padded input with surrounding whitespace", () => {
    const b64 = Buffer.from("hello!").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
    const decoded = urlBase64ToUint8Array(`  ${b64}  `);
    expect(Buffer.from(decoded).toString("utf8")).toBe("hello!");
  });
});

describe("isApplePushEndpoint", () => {
  it("matches HTTPS Apple Push hosts and rejects others", () => {
    expect(isApplePushEndpoint("https://web.push.apple.com/QABCD123")).toBe(true);
    expect(isApplePushEndpoint("https://us-east.push.apple.com/token")).toBe(true);
    expect(isApplePushEndpoint("https://push.apple.com/token")).toBe(true);
    expect(isApplePushEndpoint("https://web.push.apple.com./token")).toBe(true);
    expect(isApplePushEndpoint("http://web.push.apple.com/token")).toBe(false);
    expect(isApplePushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isApplePushEndpoint("https://evil-push.apple.com/token")).toBe(false);
    expect(isApplePushEndpoint("https://web.push.apple.com.evil.com/token")).toBe(false);
    expect(isApplePushEndpoint("not-a-url")).toBe(false);
  });
});

describe("groupThreadsForMobileInbox", () => {
  it("filters archived threads, prioritizes attention buckets, and sorts newest first", () => {
    const threads: MobileThreadLike[] = [
      { id: "archived-perm", status: "running", updatedAt: 900, archivedAt: 100 },
      { id: "perm-old", status: "idle", updatedAt: 100 },
      { id: "perm-running", status: "running", updatedAt: 500 },
      { id: "perm-error", status: "error", updatedAt: 300 },
      { id: "run-1", status: "running", updatedAt: 200 },
      { id: "run-2", status: "running", updatedAt: 400 },
      { id: "err-1", status: "error", updatedAt: 150 },
      { id: "err-2", status: "error", updatedAt: 350 },
      { id: "recent-1", status: "idle", updatedAt: 50 },
      { id: "recent-2", status: "completed", updatedAt: 250, archivedAt: null },
    ];
    const pending = new Set(["archived-perm", "perm-old", "perm-running", "perm-error"]);

    const groups = groupThreadsForMobileInbox(threads, pending);

    expect(groups.needsApproval.map((t) => t.id)).toEqual([
      "perm-running",
      "perm-error",
      "perm-old",
    ]);
    expect(groups.running.map((t) => t.id)).toEqual(["run-2", "run-1"]);
    expect(groups.error.map((t) => t.id)).toEqual(["err-2", "err-1"]);
    expect(groups.recent.map((t) => t.id)).toEqual(["recent-2", "recent-1"]);
  });

  it("does not mutate the input array", () => {
    const threads: MobileThreadLike[] = [
      { id: "a", status: "idle", updatedAt: 10 },
      { id: "b", status: "idle", updatedAt: 20 },
    ];
    groupThreadsForMobileInbox(threads, new Set());
    expect(threads.map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("formatRelativeSeen", () => {
  const now = 1_700_000_000_000;

  it("formats null, invalid, recent, minute, hour, and day values", () => {
    expect(formatRelativeSeen(null, now)).toBe("Never");
    expect(formatRelativeSeen(undefined, now)).toBe("Never");
    expect(formatRelativeSeen(0, now)).toBe("Never");
    expect(formatRelativeSeen(Number.NaN, now)).toBe("Never");
    expect(formatRelativeSeen(now - 5_000, now)).toBe("Just now");
    expect(formatRelativeSeen(now + 10_000, now)).toBe("Just now");
    expect(formatRelativeSeen(now - 60_000, now)).toBe("1m ago");
    expect(formatRelativeSeen(now - 45 * 60_000, now)).toBe("45m ago");
    expect(formatRelativeSeen(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(formatRelativeSeen(now - 2 * 86_400_000, now)).toBe("2d ago");
  });
});

describe("formatCountdown", () => {
  const now = 1_700_000_000_000;

  it("formats M:SS and clamps expired or invalid values to 0:00", () => {
    expect(formatCountdown(now + 300_000, now)).toBe("5:00");
    expect(formatCountdown(now + 65_000, now)).toBe("1:05");
    expect(formatCountdown(now + 500, now)).toBe("0:01");
    expect(formatCountdown(now, now)).toBe("0:00");
    expect(formatCountdown(now - 10_000, now)).toBe("0:00");
    expect(formatCountdown(Number.NaN, now)).toBe("0:00");
  });
});

describe("normalizePairPath and extractThreadIdFromPath", () => {
  it("matches /pair and /pair/ strictly", () => {
    expect(normalizePairPath("/pair")).toBe(true);
    expect(normalizePairPath("/pair/")).toBe(true);
    expect(normalizePairPath("/pair/extra")).toBe(false);
    expect(normalizePairPath("/pairing")).toBe(false);
    expect(normalizePairPath("/")).toBe(false);
  });

  it("extracts decoded thread IDs from /threads/:id", () => {
    expect(extractThreadIdFromPath("/threads/thr_123")).toBe("thr_123");
    expect(extractThreadIdFromPath("/threads/thr_123/")).toBe("thr_123");
    expect(extractThreadIdFromPath("/threads/thr%20with%20space")).toBe("thr with space");
    expect(extractThreadIdFromPath("/threads")).toBeNull();
    expect(extractThreadIdFromPath("/threads/")).toBeNull();
    expect(extractThreadIdFromPath("/threads/a/b")).toBeNull();
    expect(extractThreadIdFromPath("/threads/%E0%A4%A")).toBeNull();
    expect(extractThreadIdFromPath("/pair")).toBeNull();
  });
});

describe("sanitizeInternalNavUrl", () => {
  it("allows safe internal relative paths with optional query strings", () => {
    expect(sanitizeInternalNavUrl("/")).toBe("/");
    expect(sanitizeInternalNavUrl("/threads/abc")).toBe("/threads/abc");
    expect(sanitizeInternalNavUrl("/threads/abc?view=mobile")).toBe("/threads/abc?view=mobile");
    expect(sanitizeInternalNavUrl("  /threads/abc?foo=1&bar=2  ")).toBe("/threads/abc?foo=1&bar=2");
    expect(sanitizeInternalNavUrl("/threads/abc#section")).toBe("/threads/abc");
    expect(sanitizeInternalNavUrl("/a/../threads/abc?view=mobile")).toBe("/threads/abc?view=mobile");
  });

  it("blocks external, protocol-relative, backslash, scheme, control-char, and empty URLs", () => {
    expect(sanitizeInternalNavUrl("")).toBeNull();
    expect(sanitizeInternalNavUrl("   ")).toBeNull();
    expect(sanitizeInternalNavUrl("https://evil.com")).toBeNull();
    expect(sanitizeInternalNavUrl("http://evil.com/threads/abc")).toBeNull();
    expect(sanitizeInternalNavUrl("//evil.com")).toBeNull();
    expect(sanitizeInternalNavUrl("//evil.com/threads/abc")).toBeNull();
    expect(sanitizeInternalNavUrl("/\\evil.com")).toBeNull();
    expect(sanitizeInternalNavUrl("/threads\\evil")).toBeNull();
    expect(sanitizeInternalNavUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeInternalNavUrl("threads/abc")).toBeNull();
    expect(sanitizeInternalNavUrl("/\t/evil.com")).toBeNull();
    expect(sanitizeInternalNavUrl("/threads/abc\n")).toBeNull();
  });
});
