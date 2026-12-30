import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE_DEVICE_TOKEN_KEY,
  NATIVE_SERVER_URL_KEY,
  buildWsUrlForBase,
  clearNativeConnection,
  getNativeAuthHeaders,
  getNativeDeviceToken,
  getNativeServerUrl,
  hasNativeConnection,
  isCapacitorNative,
  normalizeServerBaseUrl,
  parsePairingInput,
  resolveApiUrl,
  saveNativeConnection,
} from "./mobileConnection.js";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function setMockCapacitor(native: boolean | undefined): void {
  if (native === undefined) {
    delete (globalThis as Record<string, unknown>).Capacitor;
    return;
  }
  (globalThis as Record<string, unknown>).Capacitor = {
    isNativePlatform: () => native,
  };
}

describe("mobileConnection", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("location", { protocol: "https:", host: "console.local:4317" });
    setMockCapacitor(undefined);
  });

  afterEach(() => {
    setMockCapacitor(undefined);
    vi.unstubAllGlobals();
  });

  describe("isCapacitorNative", () => {
    it("returns false when Capacitor global is absent or non-native", () => {
      expect(isCapacitorNative()).toBe(false);
      setMockCapacitor(false);
      expect(isCapacitorNative()).toBe(false);
    });

    it("returns true when Capacitor.isNativePlatform() returns true", () => {
      setMockCapacitor(true);
      expect(isCapacitorNative()).toBe(true);
    });
  });

  describe("normalizeServerBaseUrl", () => {
    it("normalizes valid http and https URLs to origin", () => {
      expect(normalizeServerBaseUrl("https://host.ts.net")).toBe("https://host.ts.net");
      expect(normalizeServerBaseUrl("  https://host.ts.net/  ")).toBe("https://host.ts.net");
      expect(normalizeServerBaseUrl("https://host.ts.net/pair#code=secret")).toBe(
        "https://host.ts.net",
      );
      expect(normalizeServerBaseUrl("http://192.168.1.50:4317/api/health?x=1")).toBe(
        "http://192.168.1.50:4317",
      );
    });

    it("rejects empty, invalid, credentialed, and non-http(s) URLs", () => {
      expect(normalizeServerBaseUrl("")).toBeNull();
      expect(normalizeServerBaseUrl("   ")).toBeNull();
      expect(normalizeServerBaseUrl("not-a-url")).toBeNull();
      expect(normalizeServerBaseUrl("javascript:alert(1)")).toBeNull();
      expect(normalizeServerBaseUrl("data:text/html,hi")).toBeNull();
      expect(normalizeServerBaseUrl("ftp://example.com")).toBeNull();
      expect(normalizeServerBaseUrl("https://user:pass@host.ts.net")).toBeNull();
    });
  });

  describe("parsePairingInput", () => {
    it("extracts origin and #code from full QR URLs", () => {
      expect(parsePairingInput("https://host.ts.net/pair#code=abc%2B123")).toEqual({
        serverBaseUrl: "https://host.ts.net",
        code: "abc+123",
        pin: null,
      });
    });

    it("extracts origin only from URLs without #code", () => {
      expect(parsePairingInput("http://100.64.0.10:4317/")).toEqual({
        serverBaseUrl: "http://100.64.0.10:4317",
        code: null,
        pin: null,
      });
    });

    it("parses 6-digit PINs", () => {
      expect(parsePairingInput(" 482910 ")).toEqual({
        serverBaseUrl: null,
        code: null,
        pin: "482910",
      });
    });

    it("treats other non-empty text as a raw pairing code", () => {
      expect(parsePairingInput("deadbeef_secret_code")).toEqual({
        serverBaseUrl: null,
        code: "deadbeef_secret_code",
        pin: null,
      });
    });

    it("rejects empty input and non-http(s) schemes like javascript:", () => {
      expect(parsePairingInput("")).toEqual({ serverBaseUrl: null, code: null, pin: null });
      expect(parsePairingInput("javascript:alert(1)")).toEqual({
        serverBaseUrl: null,
        code: null,
        pin: null,
      });
      expect(parsePairingInput("https://user:pass@host.ts.net/pair#code=abc")).toEqual({
        serverBaseUrl: null,
        code: null,
        pin: null,
      });
    });
  });

  describe("native connection storage", () => {
    it("saves, reads, reports presence, and clears connection credentials", () => {
      expect(hasNativeConnection()).toBe(false);
      expect(getNativeServerUrl()).toBeNull();
      expect(getNativeDeviceToken()).toBeNull();

      saveNativeConnection("https://box.tailnet.ts.net/pair", "tok_abc123");

      expect(localStorage.getItem(NATIVE_SERVER_URL_KEY)).toBe("https://box.tailnet.ts.net");
      expect(localStorage.getItem(NATIVE_DEVICE_TOKEN_KEY)).toBe("tok_abc123");
      expect(getNativeServerUrl()).toBe("https://box.tailnet.ts.net");
      expect(getNativeDeviceToken()).toBe("tok_abc123");
      expect(hasNativeConnection()).toBe(true);

      clearNativeConnection();
      expect(hasNativeConnection()).toBe(false);
      expect(getNativeServerUrl()).toBeNull();
      expect(getNativeDeviceToken()).toBeNull();
    });

    it("rejects invalid server URL or empty token when saving", () => {
      expect(() => saveNativeConnection("javascript:bad", "tok")).toThrow();
      expect(() => saveNativeConnection("https://box.tailnet.ts.net", "   ")).toThrow();
    });

    it("re-validates stored server URL on read", () => {
      localStorage.setItem(NATIVE_SERVER_URL_KEY, "javascript:alert(1)");
      localStorage.setItem(NATIVE_DEVICE_TOKEN_KEY, "tok_abc");
      expect(getNativeServerUrl()).toBeNull();
      expect(hasNativeConnection()).toBe(false);
    });
  });

  describe("resolveApiUrl and getNativeAuthHeaders", () => {
    it("leaves URLs untouched and omits auth headers on web/PWA/Electron", () => {
      saveNativeConnection("https://box.tailnet.ts.net", "tok_web_ignored");

      expect(resolveApiUrl("/api/threads")).toBe("/api/threads");
      expect(getNativeAuthHeaders()).toEqual({});
    });

    it("prefixes stored server URL and attaches Bearer header on Capacitor native", () => {
      setMockCapacitor(true);
      saveNativeConnection("https://box.tailnet.ts.net", "tok_native_42");

      expect(resolveApiUrl("/api/threads")).toBe("https://box.tailnet.ts.net/api/threads");
      expect(getNativeAuthHeaders()).toEqual({ Authorization: "Bearer tok_native_42" });
    });

    it("honors explicit baseUrlOverride even before native save", () => {
      setMockCapacitor(true);
      expect(resolveApiUrl("/api/mobile/pair", "https://new-host.ts.net/pair")).toBe(
        "https://new-host.ts.net/api/mobile/pair",
      );
    });
  });

  describe("buildWsUrlForBase", () => {
    it("builds wss/ws URLs from explicit http/https base URLs with optional ticket", () => {
      expect(buildWsUrlForBase("https://host.ts.net")).toBe("wss://host.ts.net/ws");
      expect(buildWsUrlForBase("https://host.ts.net/pair", "tkt+1/2")).toBe(
        "wss://host.ts.net/ws?ticket=tkt%2B1%2F2",
      );
      expect(buildWsUrlForBase("http://192.168.1.5:4317")).toBe("ws://192.168.1.5:4317/ws");
      expect(buildWsUrlForBase("http://192.168.1.5:4317", "abc")).toBe(
        "ws://192.168.1.5:4317/ws?ticket=abc",
      );
    });

    it("uses global location origin when baseUrl is null", () => {
      expect(buildWsUrlForBase(null)).toBe("wss://console.local:4317/ws");
      expect(buildWsUrlForBase(null, "t1")).toBe("wss://console.local:4317/ws?ticket=t1");
      vi.stubGlobal("location", { protocol: "http:", host: "127.0.0.1:4317" });
      expect(buildWsUrlForBase(null)).toBe("ws://127.0.0.1:4317/ws");
    });

    it("throws on invalid explicit baseUrl", () => {
      expect(() => buildWsUrlForBase("javascript:alert(1)")).toThrow();
    });
  });
});
