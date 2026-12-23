import { describe, expect, it } from "vitest";
import { OVERLAY_SELECTOR, hasBlockingOverlay, isVisibleOverlayElement } from "./useOverlayOcclusion.js";

function fakeElement(attrs: Record<string, string> = {}, rect = { width: 10, height: 10 }) {
  return {
    hidden: false,
    getAttribute: (name: string) => attrs[name] ?? null,
    getBoundingClientRect: () => rect,
  };
}

describe("useOverlayOcclusion pure helpers", () => {
  it("selects portals/modals/menus/popovers/selects by role and data-slot", () => {
    expect(OVERLAY_SELECTOR).toContain('[role="dialog"]');
    expect(OVERLAY_SELECTOR).toContain('[role="alertdialog"]');
    expect(OVERLAY_SELECTOR).toContain('[role="menu"]');
    expect(OVERLAY_SELECTOR).toContain('[role="listbox"]');
    expect(OVERLAY_SELECTOR).toContain('[data-slot="popover"]');
    expect(OVERLAY_SELECTOR).toContain('[data-slot="select-content"]');
  });

  it("ignores hidden/aria-hidden/zero-size overlay elements", () => {
    expect(isVisibleOverlayElement(fakeElement() as unknown as Element)).toBe(true);
    const hidden = fakeElement();
    hidden.hidden = true;
    expect(isVisibleOverlayElement(hidden as unknown as Element)).toBe(false);
    expect(isVisibleOverlayElement(fakeElement({ "aria-hidden": "true" }) as unknown as Element)).toBe(false);
    expect(isVisibleOverlayElement(fakeElement({}, { width: 0, height: 0 }) as unknown as Element)).toBe(false);
  });

  it("detects any visible overlay in the document", () => {
    const hiddenOverlay = fakeElement({ role: "dialog" }, { width: 0, height: 0 });
    const visibleMenu = fakeElement({ role: "menu" });
    const root = {
      querySelectorAll: () => [hiddenOverlay, visibleMenu],
    } as unknown as ParentNode;
    expect(hasBlockingOverlay(root)).toBe(true);
    const onlyHiddenRoot = {
      querySelectorAll: () => [hiddenOverlay],
    } as unknown as ParentNode;
    expect(hasBlockingOverlay(onlyHiddenRoot)).toBe(false);
    expect(hasBlockingOverlay(null)).toBe(false);
  });
});
