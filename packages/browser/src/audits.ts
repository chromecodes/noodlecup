/**
 * Lightweight, dependency-free DOM audit & preview-verification helpers used
 * by `managed-driver.ts` (`browser_a11y_audit` and `browser_preview_verify`).
 * Clean-room implementation with zero external dependencies.
 */
import type { A11yAuditReport, A11yIssue } from "./types.js";

export const PREVIEW_VIEWPORT_PRESETS = {
  desktop: { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 },
  mobile: { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 },
} as const;

export interface DomAuditInput {
  title: string;
  lang: string;
  scrollWidth: number;
  innerWidth: number;
  missingAltImages: Array<{ selector: string; src?: string }>;
  unlabeledControls: Array<{ selector: string; tag: string; type?: string }>;
  duplicateIds: Array<{ id: string; count: number }>;
  tinyTapTargets: Array<{ selector: string; width: number; height: number }>;
}

/** Pure converter from raw in-page DOM measurements to an `A11yAuditReport`. */
export function buildA11yAuditReport(url: string, input: DomAuditInput): A11yAuditReport {
  const issues: A11yIssue[] = [];
  if (!input.title.trim()) {
    issues.push({ rule: "missing-title", severity: "error", message: "Document is missing a non-empty <title>." });
  }
  if (!input.lang.trim()) {
    issues.push({ rule: "missing-lang", severity: "warning", message: "<html> element is missing a lang attribute." });
  }
  const overflowPx = Math.max(0, Math.round(input.scrollWidth - input.innerWidth));
  if (overflowPx > 1) {
    issues.push({
      rule: "horizontal-overflow",
      severity: "warning",
      message: `Page overflows horizontally by ${overflowPx}px (${input.scrollWidth}px > ${input.innerWidth}px).`,
    });
  }
  for (const img of input.missingAltImages.slice(0, 25)) {
    issues.push({
      rule: "missing-alt",
      severity: "error",
      selector: img.selector,
      message: `Image is missing an alt attribute${img.src ? ` (${img.src})` : ""}.`,
    });
  }
  for (const ctrl of input.unlabeledControls.slice(0, 25)) {
    issues.push({
      rule: "unlabeled-control",
      severity: "error",
      selector: ctrl.selector,
      message: `<${ctrl.tag}${ctrl.type ? ` type="${ctrl.type}"` : ""}> has no accessible name or label.`,
    });
  }
  for (const dup of input.duplicateIds.slice(0, 25)) {
    issues.push({
      rule: "duplicate-id",
      severity: "warning",
      selector: `#${dup.id}`,
      message: `Duplicate DOM id "${dup.id}" appears ${dup.count} times.`,
    });
  }
  for (const target of input.tinyTapTargets.slice(0, 25)) {
    issues.push({
      rule: "tiny-tap-target",
      severity: "warning",
      selector: target.selector,
      message: `Interactive target is smaller than 24×24px (${Math.round(target.width)}×${Math.round(target.height)}px).`,
    });
  }
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  return {
    url,
    viewport: { width: input.innerWidth, overflow: overflowPx > 1, overflowPx },
    errorCount,
    warningCount,
    issues,
  };
}

/**
 * Self-contained JS expression evaluated inside the target page to collect
 * raw accessibility + responsive measurements (passed to `buildA11yAuditReport`).
 */
export const A11Y_AUDIT_PAGE_FN = () => {
  const shortSel = (el: Element): string => {
    if (el.id) return `#${el.id}`;
    const tag = el.tagName.toLowerCase();
    const cls = typeof (el as HTMLElement).className === "string"
      ? (el as HTMLElement).className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".")
      : "";
    return cls ? `${tag}.${cls}` : tag;
  };
  const isVisible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = window.getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  };
  const hasLabel = (el: Element): boolean => {
    const ariaLabel = el.getAttribute("aria-label")?.trim();
    if (ariaLabel) return true;
    const labelledBy = el.getAttribute("aria-labelledby")?.trim();
    if (labelledBy) return true;
    const title = el.getAttribute("title")?.trim();
    if (title) return true;
    const tag = el.tagName.toLowerCase();
    if (tag === "button" || tag === "a") {
      if ((el.textContent ?? "").trim().length > 0) return true;
      if (el.querySelector("img[alt]") || el.querySelector("[aria-label]")) return true;
      return false;
    }
    if (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) return true;
    if (el.closest("label")) return true;
    if (el.getAttribute("placeholder")?.trim()) return true;
    return false;
  };

  const missingAltImages: Array<{ selector: string; src?: string }> = [];
  for (const img of Array.from(document.querySelectorAll("img"))) {
    if (img.getAttribute("role") === "presentation" || img.getAttribute("aria-hidden") === "true") continue;
    if (!img.hasAttribute("alt")) {
      const src = img.getAttribute("src")?.slice(0, 80);
      missingAltImages.push({ selector: shortSel(img), ...(src ? { src } : {}) });
    }
  }

  const unlabeledControls: Array<{ selector: string; tag: string; type?: string }> = [];
  for (const ctrl of Array.from(document.querySelectorAll("button, input, select, textarea"))) {
    if (!isVisible(ctrl)) continue;
    const type = ctrl.getAttribute("type")?.toLowerCase();
    if (ctrl.tagName.toLowerCase() === "input" && (type === "hidden" || type === "submit" || type === "button" || type === "reset")) {
      if (type !== "hidden" && !ctrl.getAttribute("value")?.trim() && !hasLabel(ctrl)) {
        unlabeledControls.push({ selector: shortSel(ctrl), tag: "input", type });
      }
      continue;
    }
    if (!hasLabel(ctrl)) {
      unlabeledControls.push({ selector: shortSel(ctrl), tag: ctrl.tagName.toLowerCase(), ...(type ? { type } : {}) });
    }
  }

  const idCounts = new Map<string, number>();
  for (const el of Array.from(document.querySelectorAll("[id]"))) {
    const id = el.id.trim();
    if (!id) continue;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const duplicateIds: Array<{ id: string; count: number }> = [];
  for (const [id, count] of idCounts) {
    if (count > 1) duplicateIds.push({ id, count });
  }

  const tinyTapTargets: Array<{ selector: string; width: number; height: number }> = [];
  for (const el of Array.from(document.querySelectorAll("button, a[href], input:not([type=hidden]), select, [role=button]"))) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) {
      tinyTapTargets.push({ selector: shortSel(el), width: r.width, height: r.height });
    }
  }

  return {
    title: document.title ?? "",
    lang: document.documentElement?.getAttribute("lang") ?? "",
    scrollWidth: Math.round(document.documentElement?.scrollWidth ?? 0),
    innerWidth: Math.round(window.innerWidth ?? 0),
    missingAltImages,
    unlabeledControls,
    duplicateIds,
    tinyTapTargets,
  };
};
