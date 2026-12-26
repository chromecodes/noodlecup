/**
 * Pure extractor for safe inline screenshots embedded in tool outputs
 * (`browser_screenshot`, `browser_preview_verify`, `html_render`, MCP image
 * content blocks, and `/api/artifacts/<id>/image` references).
 *
 * Security invariants:
 * - Only allows raster MIME types (`image/png`, `image/jpeg`, `image/webp`) — never SVG.
 * - Only allows strict same-origin artifact image URLs (`/api/artifacts/<id>/image`).
 * - Rejects malformed or oversized base64 payloads (> 8 MB encoded).
 */

export interface ToolImagePreview {
  id: string;
  src: string;
  alt: string;
  mimeType: string;
  /** Optional local scratch path returned by the tool (display/copy only). */
  path?: string;
  downloadName: string;
}

const ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SAFE_ARTIFACT_IMAGE_PATH = /^\/api\/artifacts\/[A-Za-z0-9_-]+\/image$/;
const SAFE_ARTIFACT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_BASE64_CHARS = 8 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/=_\r\n-]+$/;

function extForMime(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    default:
      return "png";
  }
}

function safeDataUrl(rawData: unknown, rawMime: unknown): { src: string; mimeType: string } | null {
  if (typeof rawData !== "string" || rawData.length === 0) return null;
  const trimmed = rawData.trim();
  // Already a data URL
  if (trimmed.startsWith("data:")) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=_\r\n-]+)$/i.exec(trimmed);
    if (!match) return null;
    const mimeType = match[1]!.toLowerCase();
    const payload = match[2]!.replace(/\s+/g, "");
    if (!payload || payload.length > MAX_BASE64_CHARS) return null;
    return { src: `data:${mimeType};base64,${payload}`, mimeType };
  }
  const mimeType = typeof rawMime === "string" ? rawMime.trim().toLowerCase() : "image/png";
  if (!ALLOWED_MIMES.has(mimeType)) return null;
  const payload = trimmed.replace(/\s+/g, "");
  if (!payload || payload.length > MAX_BASE64_CHARS || !BASE64_PATTERN.test(payload)) return null;
  return { src: `data:${mimeType};base64,${payload}`, mimeType };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function labelFromRecord(rec: Record<string, unknown>, fallback: string): string {
  for (const key of ["label", "title", "name"]) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  const colorScheme = typeof rec.colorScheme === "string" ? rec.colorScheme.trim() : "";
  const vp = typeof rec.viewport === "string" ? rec.viewport.trim() : "";
  if (vp && colorScheme) return `${vp} · ${colorScheme}`;
  if (vp) return vp;
  return fallback;
}

function extractFromRecord(rec: Record<string, unknown>, fallbackLabel: string, out: ToolImagePreview[]): void {
  const push = (src: string, mimeType: string, label: string, path?: string) => {
    if (out.some((existing) => existing.src === src)) return;
    const idx = out.length + 1;
    out.push({
      id: `img-${idx}`,
      src,
      alt: label,
      mimeType,
      ...(path ? { path } : {}),
      downloadName: `noodlecup-screenshot-${idx}.${extForMime(mimeType)}`,
    });
  };

  // Direct base64 payload (e.g. browser_screenshot / capture entry)
  const direct = safeDataUrl(rec.data ?? rec.base64 ?? rec.image, rec.mimeType);
  if (direct) {
    const label = labelFromRecord(rec, fallbackLabel);
    const path = typeof rec.path === "string" && rec.path.trim() ? rec.path.trim() : undefined;
    push(direct.src, direct.mimeType, label, path);
  }

  // Explicit safe same-origin artifact image URL
  if (typeof rec.imageUrl === "string" && SAFE_ARTIFACT_IMAGE_PATH.test(rec.imageUrl.trim())) {
    const label = labelFromRecord(rec, fallbackLabel);
    const path = typeof rec.imagePath === "string" && rec.imagePath.trim() ? rec.imagePath.trim() : undefined;
    push(rec.imageUrl.trim(), "image/png", label, path);
  } else if (
    typeof rec.artifactId === "string" &&
    SAFE_ARTIFACT_ID.test(rec.artifactId.trim()) &&
    (typeof rec.imagePath === "string" || rec.format === "png")
  ) {
    const label = labelFromRecord(rec, fallbackLabel);
    const path = typeof rec.imagePath === "string" && rec.imagePath.trim() ? rec.imagePath.trim() : undefined;
    push(`/api/artifacts/${rec.artifactId.trim()}/image`, "image/png", label, path);
  }

  // MCP structuredContent wrapper
  if (isObject(rec.structuredContent)) {
    extractFromRecord(rec.structuredContent, fallbackLabel, out);
  }

  // MCP content[] blocks
  if (Array.isArray(rec.content)) {
    rec.content.forEach((item, i) => {
      if (isObject(item) && item.type === "image") {
        extractFromRecord(item, `${fallbackLabel} ${i + 1}`, out);
      }
    });
  }

  // browser_preview_verify capture lists
  for (const listKey of ["captures", "screenshots"]) {
    const list = rec[listKey];
    if (!Array.isArray(list)) continue;
    list.forEach((entry, i) => {
      if (!isObject(entry)) return;
      const vp = typeof entry.viewport === "string" ? entry.viewport : "";
      const scheme = typeof entry.colorScheme === "string" ? entry.colorScheme : "";
      const entryLabel = [vp, scheme].filter(Boolean).join(" · ") || `${fallbackLabel} ${i + 1}`;
      extractFromRecord(entry, entryLabel, out);
    });
  }
}

/** Extracts zero or more safe raster screenshots from a tool output string. */
export function extractToolImages(output?: string | null, toolName?: string): ToolImagePreview[] {
  if (!output || !output.trim()) return [];
  const trimmed = output.trim();
  const baseLabel = toolName?.replace(/^.*__/, "") || "Screenshot";
  const out: ToolImagePreview[] = [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isObject(parsed)) {
        extractFromRecord(parsed, baseLabel, out);
      } else if (Array.isArray(parsed)) {
        parsed.forEach((item, i) => {
          if (isObject(item)) extractFromRecord(item, `${baseLabel} ${i + 1}`, out);
        });
      }
    } catch {
      /* fall through to plain URL match */
    }
  }

  if (out.length === 0) {
    const matches = trimmed.match(/\/api\/artifacts\/[A-Za-z0-9_-]+\/image/g) ?? [];
    for (const url of matches) {
      if (!SAFE_ARTIFACT_IMAGE_PATH.test(url)) continue;
      if (out.some((e) => e.src === url)) continue;
      const idx = out.length + 1;
      out.push({
        id: `img-${idx}`,
        src: url,
        alt: `${baseLabel} ${idx}`,
        mimeType: "image/png",
        downloadName: `noodlecup-screenshot-${idx}.png`,
      });
    }
  }

  return out;
}
