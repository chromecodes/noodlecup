# Filesystem-Verified File Links Blueprint

Status: **Implemented**

## 1. Problem
Auto-linkifying bare tokens with known extensions (`Next.js`, `Node.js`, `Vue.js`, `App.tsx`, etc.) turns ordinary prose words into clickable file pills even when no matching file exists on disk. Hardcoding framework/word blocklists violates Rule 8 (data-driven, zero hardcoding).

## 2. Systematic Design
1. **Batched, read-only existence check (`apps/server/src/runtime/file-reader.ts` + `app.ts`):**
   - Add `checkProjectFilesExist(rootPath: string, paths: readonly string[]): Record<string, boolean>` reusing the exact lexical + `realpath` root-containment checks from `file-reader.ts` (`MAX_EXISTS_BATCH = 64`).
   - Rejects absolute paths, `..` traversal, control chars, URL schemes, and symlink escapes (returns `false` for rejected entries — never leaks existence outside `rootPath`).
   - Expose `POST /api/projects/:id/files/exists` accepting `{ paths: string[] }` and returning `{ exists: Record<string, boolean> }`.
2. **Coalesced client cache (`apps/console/src/lib/fileExistsCache.ts` + `.test.ts`):**
   - Pure, React-free `FileExistsCache` keyed by `projectId` + normalized path with a 60s TTL and bounded size.
   - Coalesces concurrent queries within one tick into a single batched HTTP request (chunked at 64 paths) so a timeline with dozens of mentions performs at most 1 request.
3. **Render only verified file links (`apps/console/src/components/markdown/MarkdownRenderer.tsx`):**
   - Add optional `projectId?: string | null` prop on `MarkdownRenderer`, threaded from `Timeline.tsx`, `ParallelChatTab.tsx`, `SubagentsTab.tsx`, and `App.tsx` (also kept in `MarkdownRenderContext` so `MARKDOWN_COMPONENTS` stays static with zero Mermaid remounts!).
   - For auto-linkified `noodlecup-file://` references and inline-code references:
     - Explicit `file://` URIs with `insideProject: false` remain clickable (deliberate URIs).
     - Project-relative paths (including bare words like `Next.js` or `README.md`) are checked via `useProjectFileExists(projectId, ref.path)`:
       - Verified `true` → render full `<FileReferenceLink>` with file icon and click-to-open.
       - `false` or pending → render plain literal text (prose) or plain `<code>` (inline code).
     - When `projectId` is absent, bare single-segment tokens (no `/`) are rendered as literal text/code (only explicit paths with `/` or `file://` URIs link).

## 3. Safety & Rules
- Zero hardcoded word/framework blocklists (`Next.js`, `Node.js`, etc.).
- Zero SQL, zero shell, strict root containment.
- Preserves module-level `MARKDOWN_COMPONENTS` in `MarkdownRenderer.tsx` (never regresses Mermaid remount fix).

## 4. Verification
- Unit tests in `apps/server/src/runtime/file-reader.test.ts` (existing/missing/dir/traversal/symlink-escape).
- Unit tests in `apps/console/src/lib/fileExistsCache.test.ts` (batch coalescing, caching, TTL, chunking).
- `pnpm -r build && pnpm -r typecheck && pnpm vitest run apps/server/src/runtime/file-reader.test.ts apps/console/src/lib/fileExistsCache.test.ts apps/console/src/lib/fileLinks.test.ts && pnpm --filter @noodlecup/desktop run pack`.
