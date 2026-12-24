import { describe, expect, it } from "vitest";
import { buildPickResultWithScreenshot, ELEMENT_PICKER_SCRIPT, type RawPickedElementPayload } from "./element-picker.js";

const SAMPLE_RAW: RawPickedElementPayload = {
  url: "http://127.0.0.1:5173/dashboard",
  viewport: { width: 1280, height: 800 },
  selector: "button.submit",
  outerHtml: '<button class="submit">Save</button>',
  rect: { x: 10, y: 20, width: 80, height: 32 },
  reactSource: { component: "SubmitButton", file: "src/SubmitButton.tsx", line: 18, column: 4 },
  computedStyles: { display: "inline-flex" },
};

describe("element-picker", () => {
  it("skips screenshot immediately when tab/window is hidden (T3 #23139)", async () => {
    let called = false;
    const res = await buildPickResultWithScreenshot(SAMPLE_RAW, {
      visible: false,
      captureFn: async () => {
        called = true;
        return "data:image/png;base64,abc";
      },
    });
    expect(called).toBe(false);
    expect(res.screenshot).toEqual({ skippedReason: "hidden", dataUrl: null });
    expect(res.selector).toBe("button.submit");
    expect(res.reactSource?.file).toBe("src/SubmitButton.tsx");
  });

  it("emits full DOM/CSS/React bundle even when screenshot times out or fails (T3 #10366)", async () => {
    const timedOut = await buildPickResultWithScreenshot(SAMPLE_RAW, {
      visible: true,
      timeoutMs: 20,
      captureFn: () => new Promise(() => {}),
    });
    expect(timedOut.screenshot?.skippedReason).toBe("timeout");
    expect(timedOut.selector).toBe("button.submit");
    expect(timedOut.computedStyles.display).toBe("inline-flex");

    const failed = await buildPickResultWithScreenshot(SAMPLE_RAW, {
      visible: true,
      captureFn: async () => {
        throw new Error("GPU process crashed");
      },
    });
    expect(failed.screenshot).toEqual({
      dataUrl: null,
      error: "GPU process crashed",
      skippedReason: "failed",
    });
    expect(failed.outerHtml).toContain("Save");
  });

  it("uses capture-phase stopPropagation/preventDefault and cleans up overlay (T3 #29664)", () => {
    expect(ELEMENT_PICKER_SCRIPT).toContain("e.preventDefault()");
    expect(ELEMENT_PICKER_SCRIPT).toContain("e.stopPropagation()");
    expect(ELEMENT_PICKER_SCRIPT).toContain("removeChild(overlay)");
    expect(ELEMENT_PICKER_SCRIPT).toContain("_debugSource");
    expect(ELEMENT_PICKER_SCRIPT).toContain('e.key === "Escape"');
  });
});
