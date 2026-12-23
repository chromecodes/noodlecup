import { afterEach, describe, expect, it } from "vitest";
import { getDesktopBridge, hasDesktopBrowser } from "./desktopBridge.js";

const g = globalThis as unknown as { window?: unknown };
const originalWindow = g.window;

afterEach(() => {
  if (originalWindow === undefined) delete g.window;
  else g.window = originalWindow;
});

describe("desktopBridge feature detection", () => {
  it("returns null in a plain web/mobile browser (no preload bridge)", () => {
    delete g.window;
    expect(getDesktopBridge()).toBeNull();
    expect(hasDesktopBrowser()).toBe(false);
    g.window = {};
    expect(getDesktopBridge()).toBeNull();
    g.window = { noodlecupDesktop: { app: {} } };
    expect(getDesktopBridge()).toBeNull();
  });

  it("returns the typed bridge when Electron preload exposes browser API", () => {
    const bridge = {
      app: { info: async () => ({}) },
      window: { onShortcut: () => () => {}, onOpenUrl: () => () => {}, openExternal: async () => true },
      browser: { ensure: async () => null },
    };
    g.window = { noodlecupDesktop: bridge };
    expect(getDesktopBridge()).toBe(bridge);
    expect(hasDesktopBrowser()).toBe(true);
  });
});
