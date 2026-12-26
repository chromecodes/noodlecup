# Inline Tool Screenshots in Chat Timeline Blueprint

**Status:** Executing
**Scope:** `apps/console/src/lib/toolMedia.{ts,test.ts}`, `apps/console/src/components/ToolRow.tsx` (zero overlap with `ProvidersSection.tsx` / `providers/**`).

## 1. Goal
Mirror T3 Code's inline screenshot experience inside Noodlecup's chat timeline: when an agent calls `browser_screenshot`, `browser_preview_verify`, or `html_render` (or outputs a safe `/api/artifacts/<id>/image` URL), display the PNG/JPEG/WebP preview **directly inline** below the tool row — without forcing the user to expand raw JSON — with click-to-zoom fullscreen `Dialog`, copyable path, and download action.

## 2. Design
- **Pure helper (`apps/console/src/lib/toolMedia.ts`):**
  - `extractToolImages(output?: string, toolName?: string): ToolImagePreview[]`
  - Strict allowlist:
    - MIME types: `image/png`, `image/jpeg`, `image/webp` only (never `image/svg+xml` — avoids SVG XSS).
    - Relative URLs: strictly `/^\/api\/artifacts\/[A-Za-z0-9_-]+\/image$/` only (zero arbitrary remote/protocol URLs).
    - Base64 strings: validated characters & bounded length (`<= 8 MB` encoded).
  - Supports:
    - `browser_screenshot` JSON (`{ mimeType, data, path? }` or `structuredContent`)
    - `browser_preview_verify` captures array (`captures` / `screenshots`)
    - `html_render` artifact image response (`{ artifactId, imagePath? }`)
    - MCP `content` array entries (`{ type: "image", data, mimeType }`)
- **UI (`apps/console/src/components/ToolRow.tsx`):**
  - Renders clean thumbnail grid directly beneath the `CollapsibleTrigger` (visible even while raw JSON input/output stays collapsed).
  - Click opens fullscreen preview `Dialog` with caption, `CopyButton` for path when present, and download link.
  - Strict 3-tone OKLCH zinc tokens, zero hardcoded hex, zero native `<select>`.

## 3. Verification
- `pnpm vitest run apps/console/src/lib/toolMedia.test.ts`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- Zero hardcoded hex colors, zero native `<select>`.
