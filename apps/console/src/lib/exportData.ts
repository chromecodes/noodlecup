/**
 * Pure data-export helpers for the browser agent extraction UI (Phase 4).
 * Zero DOM at module load: `triggerDownload` is the only seam that touches
 * the document, and it degrades to a `false` return in non-browser
 * environments (node tests) instead of crashing.
 */

export interface ExportOptions {
  /**
   * Neutralize spreadsheet formula injection: cells starting with `=`, `+`,
   * `-`, `@`, tab or CR get a leading apostrophe so Excel/Sheets/LibreOffice
   * treat them as text. Off by default (data stays byte-exact).
   */
  neutralizeFormulas?: boolean;
}

/** Cell-leading characters spreadsheet apps interpret as formulas. */
// eslint-disable-next-line no-control-regex
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/** RFC 4180 field escaping: quote when the value contains `,`, `"`, CR or LF. */
function csvField(value: string, neutralize: boolean): string {
  let v = value;
  if (neutralize && FORMULA_PREFIX_RE.test(v)) v = `'${v}`;
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

/**
 * Rows → RFC 4180 CSV (CRLF line endings, doubled quotes inside quoted
 * fields). Optional formula-injection neutralization via `opts`.
 */
export function toCsv(rows: readonly (readonly string[])[], opts: ExportOptions = {}): string {
  const neutralize = opts.neutralizeFormulas === true;
  return rows
    .map((row) => row.map((cell) => csvField(String(cell ?? ""), neutralize)).join(","))
    .join("\r\n");
}

/**
 * Rows → TSV for clipboard paste into spreadsheets. TSV has no quoting
 * standard, so tabs/newlines inside cells are replaced with spaces.
 */
export function toTsv(rows: readonly (readonly string[])[], _opts: ExportOptions = {}): string {
  return rows
    .map((row) => row.map((cell) => String(cell ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"))
    .join("\n");
}

/** Pretty-printed JSON (2-space indent), stable key order preserved. */
export function toJsonPretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Strip path separators and control characters from a download filename. */
export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 128) : "download";
}

/**
 * Trigger a browser download for `content` (string or Blob) as `filename`.
 * Returns false — without throwing — outside a browser environment.
 */
export function triggerDownload(filename: string, content: Blob | string, mimeType = "text/plain"): boolean {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  try {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = sanitizeFilename(filename);
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Revoke on the next macrotask chain so the click has started.
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* best-effort cleanup */
      }
    }, 10_000);
    return true;
  } catch {
    return false;
  }
}
