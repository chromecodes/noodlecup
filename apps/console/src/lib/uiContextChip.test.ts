import { describe, expect, it } from "vitest";
import {
  formatUiContextPrompt,
  MAX_OUTER_HTML_BYTES,
  normalizeUiContextChip,
  truncateOuterHtml,
} from "./uiContextChip.js";

describe("uiContextChip", () => {
  it("truncates outerHtml to <= 2 KB", () => {
    const huge = `<div>${"x".repeat(MAX_OUTER_HTML_BYTES + 500)}</div>`;
    const out = truncateOuterHtml(huge);
    expect(out.length).toBeLessThanOrEqual(MAX_OUTER_HTML_BYTES);
    expect(out.endsWith("…")).toBe(true);
  });

  it("remains partial-safe when screenshot capture fails or tab is hidden (T3 #10366 / #23139)", () => {
    const timedOut = normalizeUiContextChip({
      selector: "button.save",
      url: "http://127.0.0.1:5173/settings",
      viewport: { width: 1440, height: 900 },
      outerHtml: '<button class="save">Save</button>',
      reactSource: { component: "SaveButton", file: "src/SaveButton.tsx", line: 42, column: 7 },
      computedStyles: { display: "inline-flex", color: "rgb(255, 255, 255)" },
      errors: ["TypeError: undefined is not a function"],
      screenshot: { skippedReason: "timeout", error: "screenshot timed out after 5s" },
    });
    const prompt = formatUiContextPrompt(timedOut);
    expect(prompt).toContain("button.save");
    expect(prompt).toContain("<SaveButton> `src/SaveButton.tsx:42:7`");
    expect(prompt).toContain("display: inline-flex");
    expect(prompt).toContain("screenshot timed out after 5s");
    expect(prompt).toContain('<button class="save">Save</button>');

    const hidden = normalizeUiContextChip({
      selector: "main",
      screenshot: { skippedReason: "hidden" },
    });
    expect(formatUiContextPrompt(hidden)).toContain("preview tab hidden/occluded");
  });

  it("handles missing React source gracefully and caps errors at 5", () => {
    const chip = normalizeUiContextChip({
      selector: "div.card",
      reactSource: null,
      errors: ["e1", "e2", "e3", "e4", "e5", "e6", "e7"],
    });
    expect(chip.reactSource).toBeNull();
    expect(chip.errors).toEqual(["e3", "e4", "e5", "e6", "e7"]);
    const prompt = formatUiContextPrompt(chip);
    expect(prompt).not.toContain("React Source");
  });
});
