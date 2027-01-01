import { beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor, registerPlugin } from "@capacitor/core";

import {
  CapacitorKeystoreSecureStorage,
  InMemorySecureStorage,
  createDefaultSecureStorage,
  type KeystoreStoragePlugin,
} from "./secureStorage.js";

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: vi.fn(),
    getPlatform: vi.fn(),
  },
  registerPlugin: vi.fn(),
}));

/** Fully-controlled fake of the native plugin; every method is a spy. */
function makePlugin(): KeystoreStoragePlugin {
  return {
    get: vi.fn(async ({ key }: { key: string }) => ({ value: `value-of:${key}` })),
    set: vi.fn(async (_options: { key: string; value: string }) => undefined),
    delete: vi.fn(async (_options: { key: string }) => undefined),
    keys: vi.fn(async () => ({ keys: ["a", "b"] })),
    clear: vi.fn(async () => undefined),
  };
}

function givenAndroidNative() {
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  vi.mocked(Capacitor.getPlatform).mockReturnValue("android");
}

describe("CapacitorKeystoreSecureStorage", () => {
  let plugin: KeystoreStoragePlugin;

  beforeEach(() => {
    vi.resetAllMocks();
    plugin = makePlugin();
  });

  it("get delegates to the plugin and returns its value", async () => {
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.get("noodlecup-mobile:identity-private-jwk")).resolves.toBe(
      "value-of:noodlecup-mobile:identity-private-jwk",
    );
    expect(plugin.get).toHaveBeenCalledWith({ key: "noodlecup-mobile:identity-private-jwk" });
  });

  it("get normalizes undefined native value to explicit null", async () => {
    plugin.get = vi.fn(async () => ({ value: undefined as unknown as string | null }));
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.get("k")).resolves.toBeNull();
  });

  it("get passes through explicit null unchanged", async () => {
    plugin.get = vi.fn(async () => ({ value: null }));
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.get("k")).resolves.toBeNull();
  });

  it("set delegates with exact arguments", async () => {
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await adapter.set("k", "secret-value");
    expect(plugin.set).toHaveBeenCalledWith({ key: "k", value: "secret-value" });
  });

  it("delete delegates", async () => {
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await adapter.delete("k");
    expect(plugin.delete).toHaveBeenCalledWith({ key: "k" });
  });

  it("keys delegates and returns the array", async () => {
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.keys()).resolves.toEqual(["a", "b"]);
  });

  it("keys normalizes undefined native array to empty array", async () => {
    plugin.keys = vi.fn(async () => ({ keys: undefined as unknown as string[] }));
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.keys()).resolves.toEqual([]);
  });

  it("clear delegates", async () => {
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await adapter.clear();
    expect(plugin.clear).toHaveBeenCalledTimes(1);
  });

  it("propagates native rejections unswallowed (get)", async () => {
    plugin.get = vi.fn(async () => {
      throw new Error("decryption_failed: AEADBadTagException");
    });
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.get("k")).rejects.toThrow(/decryption_failed/);
  });

  it("propagates native rejections unswallowed (set/delete/keys/clear)", async () => {
    plugin.set = vi.fn(async () => { throw new Error("storage_write_failed"); });
    plugin.delete = vi.fn(async () => { throw new Error("invalid_argument"); });
    plugin.keys = vi.fn(async () => { throw new Error("keystore_error"); });
    plugin.clear = vi.fn(async () => { throw new Error("storage_write_failed"); });
    const adapter = new CapacitorKeystoreSecureStorage(plugin);
    await expect(adapter.set("k", "v")).rejects.toThrow("storage_write_failed");
    await expect(adapter.delete("k")).rejects.toThrow("invalid_argument");
    await expect(adapter.keys()).rejects.toThrow("keystore_error");
    await expect(adapter.clear()).rejects.toThrow("storage_write_failed");
  });

  it("defaults to the registered native plugin when constructed without injection", async () => {
    const stub = makePlugin();
    vi.mocked(registerPlugin).mockReturnValue(stub as unknown as ReturnType<typeof registerPlugin>);
    const adapter = new CapacitorKeystoreSecureStorage();
    await expect(adapter.get("k")).resolves.toBe("value-of:k");
    expect(registerPlugin).toHaveBeenCalledWith("KeystoreStorage");
  });
});

describe("createDefaultSecureStorage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("returns the Keystore-backed adapter on native Android", () => {
    givenAndroidNative();
    const stub = makePlugin();
    vi.mocked(registerPlugin).mockReturnValue(stub as unknown as ReturnType<typeof registerPlugin>);
    const adapter = createDefaultSecureStorage();
    expect(adapter).toBeInstanceOf(CapacitorKeystoreSecureStorage);
    expect(registerPlugin).toHaveBeenCalledWith("KeystoreStorage");
  });

  it("returns the in-memory fallback on the web platform", () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    vi.mocked(Capacitor.getPlatform).mockReturnValue("web");
    expect(createDefaultSecureStorage()).toBeInstanceOf(InMemorySecureStorage);
    expect(registerPlugin).not.toHaveBeenCalled();
  });

  it("returns the in-memory fallback on native iOS (not Android)", () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(Capacitor.getPlatform).mockReturnValue("ios");
    expect(createDefaultSecureStorage()).toBeInstanceOf(InMemorySecureStorage);
    expect(registerPlugin).not.toHaveBeenCalled();
  });
});
