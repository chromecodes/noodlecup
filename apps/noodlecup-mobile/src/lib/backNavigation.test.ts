import { afterEach, describe, expect, it } from "vitest";
import {
  attachGlobalBackBridge,
  clearBackHandlers,
  dispatchBack,
  registerBackHandler,
} from "./backNavigation.js";

describe("backNavigation", () => {
  afterEach(() => {
    clearBackHandlers();
  });

  it("dispatches handlers in LIFO order and stops at first true", () => {
    const calls: string[] = [];
    registerBackHandler(() => { calls.push("root"); return true; });
    registerBackHandler(() => { calls.push("sheet"); return true; });

    expect(dispatchBack()).toBe(true);
    expect(calls).toEqual(["sheet"]);
  });

  it("falls through handlers returning false", () => {
    const calls: string[] = [];
    registerBackHandler(() => { calls.push("root"); return true; });
    registerBackHandler(() => { calls.push("noop"); return false; });

    expect(dispatchBack()).toBe(true);
    expect(calls).toEqual(["noop", "root"]);
  });

  it("returns false when no handler consumes back", () => {
    registerBackHandler(() => false);
    expect(dispatchBack()).toBe(false);
  });

  it("unregisters cleanly without removing siblings", () => {
    const calls: string[] = [];
    registerBackHandler(() => { calls.push("first"); return true; });
    const offSecond = registerBackHandler(() => { calls.push("second"); return true; });
    offSecond();

    expect(dispatchBack()).toBe(true);
    expect(calls).toEqual(["first"]);
  });

  it("ignores throwing handlers and continues down the stack", () => {
    registerBackHandler(() => true);
    registerBackHandler(() => { throw new Error("boom"); });

    expect(dispatchBack()).toBe(true);
  });

  it("attaches and detaches window.__noodlecupHandleBack when window exists", () => {
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    const prev = g.window;
    const fakeWin: Record<string, unknown> = {};
    g.window = fakeWin;
    try {
      const detach = attachGlobalBackBridge();
      registerBackHandler(() => true);
      expect(typeof fakeWin.__noodlecupHandleBack).toBe("function");
      expect((fakeWin.__noodlecupHandleBack as () => boolean)()).toBe(true);
      detach();
      expect(fakeWin.__noodlecupHandleBack).toBeUndefined();
    } finally {
      if (prev === undefined) delete g.window;
      else g.window = prev;
    }
  });
});
