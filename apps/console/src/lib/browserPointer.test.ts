import { describe, expect, it } from "vitest";
import { mapClientPointToViewport, playwrightKey } from "./browserPointer.js";

describe("mapClientPointToViewport — object-contain scaling", () => {
  // A 1024×640 frame rendered inside a 440×600 panel element at (0,0):
  // contain scale = min(440/1024, 600/640) = 0.4297 → displayed 440×275,
  // letterboxed vertically with (600-275)/2 = 162.5px bars top and bottom.
  const rect = { left: 0, top: 0, width: 440, height: 600 };
  const frameW = 1024;
  const frameH = 640;

  it("maps the displayed center to the viewport center", () => {
    const scale = 440 / 1024;
    const displayedH = 640 * scale;
    const centerY = (600 - displayedH) / 2 + displayedH / 2;
    const mapped = mapClientPointToViewport(220, centerY, rect, frameW, frameH);
    expect(mapped).toEqual({ x: 512, y: 320 });
  });

  it("scales clicks identically at any panel width", () => {
    // Same relative point (25%, 50% of the displayed image) in a wide panel.
    const wideRect = { left: 0, top: 0, width: 880, height: 600 };
    const scale = Math.min(880 / 1024, 600 / 640); // 0.859
    const displayedW = 1024 * scale;
    const displayedH = 640 * scale;
    const clientX = (880 - displayedW) / 2 + displayedW * 0.25;
    const clientY = (600 - displayedH) / 2 + displayedH * 0.5;
    const mappedWide = mapClientPointToViewport(clientX, clientY, wideRect, frameW, frameH);
    const narrowScale = 440 / 1024;
    const narrowX = (440 - 1024 * narrowScale) / 2 + 1024 * narrowScale * 0.25;
    const narrowY = (600 - 640 * narrowScale) / 2 + 640 * narrowScale * 0.5;
    const mappedNarrow = mapClientPointToViewport(narrowX, narrowY, rect, frameW, frameH);
    expect(mappedWide).toEqual({ x: 256, y: 320 });
    expect(mappedNarrow).toEqual(mappedWide);
  });

  it("respects an offset element rect", () => {
    const mapped = mapClientPointToViewport(100 + 51.2, 50 + 32, { left: 100, top: 50, width: 1024, height: 640 }, frameW, frameH);
    expect(mapped).toEqual({ x: 51, y: 32 }); // scale 1 here → rounds to nearest px
  });

  it("returns null for letterbox bars and degenerate inputs", () => {
    // Top letterbox bar (y < 162.5) is not part of the viewport.
    expect(mapClientPointToViewport(220, 10, rect, frameW, frameH)).toBeNull();
    // Outside the displayed image horizontally is impossible here (width fits),
    // but zero/negative rects or frames are rejected.
    expect(mapClientPointToViewport(10, 10, { left: 0, top: 0, width: 0, height: 100 }, frameW, frameH)).toBeNull();
    expect(mapClientPointToViewport(10, 10, rect, 0, 640)).toBeNull();
    expect(mapClientPointToViewport(10, 10, rect, 1024, -5)).toBeNull();
  });
});

describe("playwrightKey — keyboard capture translation", () => {
  const base = { key: "a", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

  it("passes printable chars and named keys through", () => {
    expect(playwrightKey(base)).toBe("a");
    expect(playwrightKey({ ...base, key: "Enter" })).toBe("Enter");
    expect(playwrightKey({ ...base, key: "Backspace" })).toBe("Backspace");
    expect(playwrightKey({ ...base, key: "Tab" })).toBe("Tab");
    expect(playwrightKey({ ...base, key: "ArrowLeft" })).toBe("ArrowLeft");
    expect(playwrightKey({ ...base, key: "A", shiftKey: true })).toBe("Shift+A");
  });

  it("builds modifier combos in Playwright syntax", () => {
    expect(playwrightKey({ ...base, key: "a", ctrlKey: true })).toBe("Control+a");
    expect(playwrightKey({ ...base, key: "c", ctrlKey: true })).toBe("Control+c");
    expect(playwrightKey({ ...base, key: "v", ctrlKey: true })).toBe("Control+v");
    expect(playwrightKey({ ...base, key: "l", ctrlKey: true })).toBe("Control+l");
    expect(playwrightKey({ ...base, key: "a", metaKey: true })).toBe("Meta+a");
    expect(playwrightKey({ ...base, key: "z", ctrlKey: true, shiftKey: true })).toBe("Control+Shift+z");
  });

  it("keeps bare modifier keys as-is", () => {
    expect(playwrightKey({ ...base, key: "Shift", shiftKey: true })).toBe("Shift");
    expect(playwrightKey({ ...base, key: "Control", ctrlKey: true })).toBe("Control");
    expect(playwrightKey({ ...base, key: "Meta", metaKey: true })).toBe("Meta");
  });
});
