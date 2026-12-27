# End-to-End File Links, File-Type Icons & Click-to-Open Blueprint

**Status:** Executing
**Scope:** Console markdown/file-reference rendering, inline code file references, right-panel Files tab, panel-tab link context, and server open-in target resolution.

## 1. Root Causes Found

1. **ReactMarkdown URL sanitizer drops custom schemes.**
   `react-markdown` uses `defaultUrlTransform`, which only permits `http(s)`, `ircs`, `mailto`, and `xmpp`. Every `file://...` href and every generated `noodlecup-file://...` / `noodlecup-thread://...` href is rewritten to `""` before our `a` component runs. As a result markdown file links become inert anchors and linkified references never reach `FileReferenceLink`.
2. **Linkify regexes are not balanced-parenthesis aware.**
   - The markdown-link protection regex `!?\[[^\]]*\]\([^)]*\)` truncates at `(client)` inside `[page.tsx](file:///.../src/app/(client)/page.tsx)`.
   - `BARE_FILE_URI_RE` stops at `)`, splitting bare `file:///.../(client)/page.tsx` into a wrong link plus trailing text.
   - `CANDIDATE_RE` excludes `(` `)` and leading `.`, so `src/app/(client)/page.tsx` and `.ai-export/build_context.py` never match in prose/tool text.
3. **Inline backticked file paths are inert.**
   `linkifyFileReferences` protects every `` `...` `` span to preserve commands, and `MarkdownRenderer`'s `code:` override renders plain `<code>`. Single-token paths such as `` `README.md` `` and `` `/abs/backup.tar.gz` `` get no icon and no click action.
4. **Server open-in rejects valid out-of-project targets.**
   `resolveTargetPath` forces every target to resolve inside `rootPath`, returning `400 path escapes project root` for explicit absolute `file://` targets outside the project (e.g. `personal_doc`). It also always passes `-g` for directories and makes `files` open the project root instead of the target.
5. **Panel link context is lost outside the main thread.**
   `handleOpenFileInPanel`/`handleOpenFileReference` in `App.tsx` always use the active main thread/project (and `handleOpenFileInPanel`'s empty-dep `useCallback` captures stale closures). Parallel Chat and Subagent tabs for another project therefore open the wrong project root, and `FilesTab` ignores per-request project ids.
6. **FilesTab path/error handling gaps.**
   `openFile` does not decode `%20` URL-encoded paths; a request for project B opens against project A's `projectId`; failed reads lose the server's honest error message (`optionalReq` converts every 404 to `{ ok: false }`) and show only generic text.

## 2. Systematic Design

### Pure helpers (`apps/console/src/lib/fileLinks.ts`, `fileIcons.ts`)
- Keep `KNOWN_FILE_EXTENSIONS`, `classifyFileIcon`, `FileTypeIcon`, `FileReferenceLink` as single sources of truth.
- `CANDIDATE_RE` accepts route groups/brackets (`(client)`, `[id]`), leading dot-directories, and `%`; token trimming removes sentence punctuation and unbalanced trailing `)`/`]`.
- Decode percent-encoded path segments safely (`%20` → space) before validation; still reject `..`, control chars, Windows drives, URL schemes, absolute relative-parser inputs.
- `linkifyLine`:
  - protects inline code spans (single/multi-backtick runs) and existing markdown links using a balanced scanner (balanced destination parens, `<...>` destinations, optional titles, escapes);
  - converts bare `file:///...` URIs using a balanced scanner that stops at whitespace/quotes/angle brackets/brackets and consumes balanced parentheses;
  - keeps all version/size/duration/timestamp false positives rejected via `parseFileReference`.
- Add `parseInlineCodeFileReference(raw, projectRootPath)`: only single-token values (no whitespace) that parse as a relative path, absolute path, or `file://` URI; commands and all numeric/unit tokens return `null`.
- Add safe `decodeFileRefPath(path)` used by FilesTab to normalize `%20` and separators without breaking literal paths.

### Markdown rendering (`apps/console/src/components/markdown/MarkdownRenderer.tsx`)
- Pass a custom `urlTransform` that preserves `file:`, `noodlecup-file:`, and `noodlecup-thread:` while delegating everything else to `defaultUrlTransform`.
- Track block code via an `InPreContext` provider wrapped around `pre` children; inline `code:` spans (outside `<pre>`) parse with `parseInlineCodeFileReference` and render `<FileReferenceLink>` when a handler exists, otherwise keep plain `<code>`.
- Render callout bodies through the same `MarkdownContent` pipeline so links inside callouts also work.
- Keep file-link pills aligned, single-line, visibly icon-prefixed, and constrained with `max-w-full`.

### Click-to-open end-to-end
- `FileReferenceLink` handlers accept an optional `FileLinkContext { threadId?, projectId? }`; Parallel Chat wraps the handlers with its own thread/project so clicks use the right root, including imported subagent threads.
- `App.tsx` handlers use a latest-workspace ref (fix stale closure) and honor context; in-panel requests carry the target `projectId`; missing project / read errors surface honest `ws.setError` / viewer banner messages.
- `FilesTab` uses the request's project when present, resets on project prop changes, normalizes paths (`%20`, leading `.ai-export/`, parens, subdirs), and shows honest server error text with an Open-in menu/retry-friendly banner.
- `api.projectFile` keeps graceful degradation only for genuinely missing routes/network, while surfacing real 404/400/413/415 server messages.
- Server `open-in-app.ts`:
  - rejects NUL/control chars and any `..` path segment;
  - relative paths remain strictly contained under the project root;
  - explicit absolute paths are allowed when normalized, existing, and traversal-free (user-clicked `file://` links outside the project);
  - directory targets open as folders (`vscode`/`cursor`/`zed` receive the directory; `files` opens the target), files keep `-g file:line:col` / `file:line:col`;
  - still spawns with fixed argv arrays, never a shell.
- `file-reader.ts` remains strict project-relative-only; add tests for parens/spaces and traversal/secret rejection.

### Timeline / tool surfaces
- Pass both `onOpenFileInPanel` and `onOpenFileReference` through `Timeline`, `ProcessLoopBlock`, and `ToolRow`; render tool output/error with `FileReferenceText` for consistent icons/links.
- `Timeline` user messages, assistant markdown, tool outputs/errors, and error rows all use the shared link/icon components.
- `FilesTab` tree/viewer continue using `FileTypeIcon`; Git diff file rows reuse `FileReferenceText`.

## 3. Verification Plan
- `apps/console/src/lib/fileLinks.test.ts`: every real pattern from thread `thr_py3i8kdrkf` (`file://` inside/outside project, `%20`, directories, `(client)/page.tsx`, `.ai-export/...`, inline code paths, commands rejected, all version/size/time false positives, balanced-paren protection, inline-code parser).
- `apps/server/src/runtime/open-in-app.test.ts`: relative parens/spaces, absolute out-of-project file/dir, directory argv, traversal/NUL/nonexistent rejection, files target.
- `apps/server/src/runtime/file-reader.test.ts`: parens/spaces reads, directory/binary/secret/traversal/absolute rejection.
- Run `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`; static audit changed files for zero hardcoded hex/rgb/hsl colors, zero native dropdown elements, zero blocking confirm dialogs, and zero SQL outside `packages/db/`.
