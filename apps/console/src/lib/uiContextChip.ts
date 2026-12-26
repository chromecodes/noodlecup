/**
 * Pure, React-free helpers for UI Element Picker / Region Annotation chips
 * (Phase T2 blueprint §2–3.1).
 *
 * Avoids T3 Code's 3 verified bugs by construction:
 * - #10366: partial-safe capture — ALWAYS emits DOM/CSS/React/error chip even
 *   if screenshot capture fails or times out (`screenshot: null` + error note).
 * - #29664: isolated overlay controls (`stopPropagation` + `preventDefault`)
 *   and clean pointer/listener teardown on click or Escape.
 * - #23139: visibility guard skips frame capture cleanly when hidden/occluded.
 */

export const MAX_OUTER_HTML_BYTES = 2048;
export const MAX_CHIP_ERRORS = 5;

export const KEY_COMPUTED_STYLE_PROPS = [
  "display",
  "position",
  "flex-direction",
  "align-items",
  "justify-content",
  "gap",
  "grid-template-columns",
  "width",
  "height",
  "padding",
  "margin",
  "overflow",
  "z-index",
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
] as const;

export interface ReactSourcePointer {
  component: string | null;
  file: string;
  line: number;
  column: number | null;
}

export interface UiContextChipScreenshot {
  attachmentId?: string | null;
  dataUrl?: string | null;
  error?: string | null;
  skippedReason?: "hidden" | "timeout" | "failed" | null;
}

export interface UiContextChip {
  kind: "element" | "region";
  url: string;
  viewport: { width: number; height: number };
  selector: string;
  outerHtml: string;
  reactSource: ReactSourcePointer | null;
  computedStyles: Record<string, string>;
  errors: string[];
  screenshot: UiContextChipScreenshot | null;
  comment?: string;
}

/**
 * Phase T9 D3: a chip attached to the composer draft. Carries a unique id so
 * the Composer can render it as a removable visual chip; serialization back
 * into the outgoing message reuses {@link formatUiContextPrompt} (the T3
 * #10366/#23139 partial-safe guarantees baked into `normalizeUiContextChip`
 * are preserved — a chip always exists even without a screenshot).
 */
export interface AttachedUiContextChip extends UiContextChip {
  id: string;
}

export function truncateOuterHtml(html: string, maxChars = MAX_OUTER_HTML_BYTES): string {
  const trimmed = html.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * Partial-safe normalizer (avoids T3 #10366 & #23139): always produces a
 * usable chip bundle even when screenshot capture failed or the tab was hidden.
 */
export function normalizeUiContextChip(raw: Partial<UiContextChip> & { selector?: string }): UiContextChip {
  const styles: Record<string, string> = {};
  if (raw.computedStyles && typeof raw.computedStyles === "object") {
    for (const [k, v] of Object.entries(raw.computedStyles)) {
      if (typeof v === "string" && v.trim().length > 0) styles[k] = v.trim();
    }
  }
  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((e): e is string => typeof e === "string" && e.trim().length > 0).slice(-MAX_CHIP_ERRORS)
    : [];
  const reactSource: ReactSourcePointer | null =
    raw.reactSource &&
    typeof raw.reactSource.file === "string" &&
    raw.reactSource.file.trim().length > 0 &&
    typeof raw.reactSource.line === "number" &&
    Number.isFinite(raw.reactSource.line)
      ? {
          component: typeof raw.reactSource.component === "string" ? raw.reactSource.component : null,
          file: raw.reactSource.file.trim(),
          line: Math.trunc(raw.reactSource.line),
          column:
            typeof raw.reactSource.column === "number" && Number.isFinite(raw.reactSource.column)
              ? Math.trunc(raw.reactSource.column)
              : null,
        }
      : null;

  return {
    kind: raw.kind === "region" ? "region" : "element",
    url: typeof raw.url === "string" ? raw.url : "",
    viewport: {
      width: typeof raw.viewport?.width === "number" && Number.isFinite(raw.viewport.width) ? Math.round(raw.viewport.width) : 0,
      height: typeof raw.viewport?.height === "number" && Number.isFinite(raw.viewport.height) ? Math.round(raw.viewport.height) : 0,
    },
    selector: typeof raw.selector === "string" && raw.selector.trim() ? raw.selector.trim() : "body",
    outerHtml: truncateOuterHtml(typeof raw.outerHtml === "string" ? raw.outerHtml : ""),
    reactSource,
    computedStyles: styles,
    errors,
    screenshot: raw.screenshot ?? null,
    ...(raw.comment?.trim() ? { comment: raw.comment.trim() } : {}),
  };
}

/** Formats a picked UI element/region chip into token-lean prompt Markdown. */
export function formatUiContextPrompt(chip: UiContextChip): string {
  const lines: string[] = [];
  const label = chip.kind === "region" ? "UI Region" : "UI Element";
  lines.push(`### ${label}: \`${chip.selector}\``);
  if (chip.comment) lines.push(`> ${chip.comment}`);
  if (chip.url) lines.push(`- **URL:** ${chip.url} (${chip.viewport.width}×${chip.viewport.height})`);
  if (chip.reactSource) {
    const loc = `${chip.reactSource.file}:${chip.reactSource.line}${chip.reactSource.column ? `:${chip.reactSource.column}` : ""}`;
    lines.push(`- **React Source:** ${chip.reactSource.component ? `<${chip.reactSource.component}> ` : ""}\`${loc}\``);
  }
  const styleEntries = Object.entries(chip.computedStyles);
  if (styleEntries.length > 0) {
    lines.push(`- **Styles:** ${styleEntries.map(([k, v]) => `${k}: ${v}`).join("; ")}`);
  }
  if (chip.screenshot?.skippedReason === "hidden") {
    lines.push(`- **Screenshot:** skipped (preview tab hidden/occluded)`);
  } else if (chip.screenshot?.error) {
    lines.push(`- **Screenshot:** unavailable (${chip.screenshot.error})`);
  } else if (chip.screenshot?.attachmentId) {
    lines.push(`- **Screenshot attachment:** \`${chip.screenshot.attachmentId}\``);
  }
  if (chip.errors.length > 0) {
    lines.push(`- **Recent errors (${chip.errors.length}):**`);
    for (const err of chip.errors) lines.push(`  - ${err}`);
  }
  if (chip.outerHtml) {
    lines.push("```html");
    lines.push(chip.outerHtml);
    lines.push("```");
  }
  return lines.join("\n");
}
