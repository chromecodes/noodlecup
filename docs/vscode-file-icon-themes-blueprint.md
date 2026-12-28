# Blueprint — VS Code-style file & folder icon themes (extensible registry)

Status: implemented · Branch: `t3/add-vs-code-style-extensible-file-folder` · Base: `97b08e6`

## Goal

Crisp, VS Code-style file & folder icons everywhere files are named — inline chat
links, Subagents / Parallel Chat pills, the right-panel File Manager tree, and a
new **Settings → Appearance → File icon theme** selector — driven by one
extensible icon-theme registry with a plugin-SDK contribution contract so future
extensions can ship their own icon themes.

## Licenses (Rule #5 — verified from node_modules `package.json`)

| Package | Version | License | Role |
|---|---|---|---|
| `vscode-icons-js` | `11.6.1` | `MIT` | The real file/folder → icon mapping (generated from the vscode-icons project) |
| `@iconify-json/vscode-icons` | `1.2.110` | `MIT` | SVG icon *bodies* (path data) for every mapped icon name (481/481 coverage verified) |

Both installed only in `apps/console`. No runtime CDN; everything offline-bundled.

## Architecture

### 1. Plugin SDK contract — `packages/plugin-sdk/src/index.ts` (additive)

VS Code-compatible `IconThemeContribution` schema, exposed standalone and via a
new optional `contributes: { iconThemes: [...] }` manifest field:

- `id` (slug), `label`, `description?`, `source?` (`"builtin" | "plugin"`, default `"plugin"`)
- `file` / `folder` / `folderExpanded` default definition ids
- `fileNames` / `fileExtensions` / `folderNames` / `folderNamesExpanded` lookup maps (definition ids)
- `iconDefinitions: Record<defId, { source }>` where `source` is either an
  SVG **data URI** (`data:image/svg+xml,…`, size-capped) or a **safe bundled
  ref** (`bundle:<collection>:<icon>`). A regex guard rejects everything else —
  `javascript:`, remote `http(s)://`, `file:` — at validation time.
- Purely additive: existing manifests keep validating (field optional, max
  counts bounded). No behavior change for old tests.

### 2. Registry — `apps/console/src/lib/fileIconThemes.ts` (pure, React-free)

- `FileIconThemeManifest`: id/label/description/source + `renderer: "lucide" | "svg"`
  + defaults + lookup maps + `iconDefinitions`.
- **Builtins:**
  - `vscode` (default) — `renderer: "svg"`. Its manifest maps/definitions are
    built at runtime from `vscode-icons-js`'s real generated maps
    (`FileNamesToIcon`, `FileExtensions{1,2}ToIcon`, `FolderNamesToIcon`,
    `DEFAULT_*`) inside a lazy chunk — zero hardcoded extension switches.
    Before the chunk loads it degrades gracefully to a defaults-only stub that
    renders the lucide fallback for one frame.
  - `monochrome` — `renderer: "lucide"`; delegates to the existing
    `classifyFileIcon` + lucide set (pairs with Mono Dark / Mono Light).
- Resolution (pure, exported, tested):
  - `resolveFileIconDef(theme, path)`: basename in `fileNames` (case-insensitive)
    → longest dot-suffix in `fileExtensions` (handles `d.ts`, `js.map`) → `file`.
  - `resolveFolderIconDef(theme, name, expanded)`: `folderNamesExpanded` (when
    expanded) → `folderNames` (case-insensitive) → `folderExpanded` / `folder`.
- `parseIconThemeContribution(raw)` + `mergePluginIconThemes(builtins, rawList)`:
  validates via the SDK schema; invalid entries skipped, duplicate ids skipped,
  builtins never overridden. This is the dynamic extension-loading hook.
- Pref: `readFileIconThemePref()` / `writeFileIconThemePref()` on
  `localStorage["noodlecup:file-icon-theme"]`, default `"vscode"`, unknown /
  corrupt values fall back to `"vscode"`.
- `isSafeIconSource()` guard shared by SDK validation and console rendering.

### 3. Lazy icon data — `apps/console/src/lib/vscodeIconData.ts`

Single `loadVscodeIconData()` (module-level promise cache) dynamically importing
`vscode-icons-js` maps + `@iconify-json/vscode-icons/icons.json`. Vite emits
them as a lazy chunk — the main bundle carries only the small registry.
Produces `{ vscodeThemeManifest, bodyFor(bundleRef) }`.

### 4. Context — `apps/console/src/components/FileIconThemeProvider.tsx`

`FileIconThemeProvider` wraps the app root in `App.tsx`: holds the selected id
(persisted), merges plugin contributions (prop seam for the future plugin
pipeline), triggers the lazy icon-data load once, and exposes
`useFileIconTheme()` + `useActiveIconTheme()`. A nested provider with a fixed
`themeId` prop powers the Settings preview strips. Changing the theme in
Settings updates every pill and the tree live — no reload.

### 5. Components

- `FileReferenceLink.tsx`: `FileTypeIcon({path})` renders the active theme's
  icon (`h-3.5 w-3.5`, full-color SVG for `vscode`, lucide for `monochrome`,
  lucide fallback while SVG data loads); new `FolderTypeIcon({name, expanded})`
  for directory pills.
- `FilesTab.tsx`: folder rows use `<FolderTypeIcon name={node.name} expanded={isOpen} />`,
  file rows + viewer header keep `<FileTypeIcon path={…} />` — both theme-aware.
- `AppearanceSection.tsx`: new **File icon theme** `SettingsGroup` — selectable
  theme cards (data-driven from the registry, builtin + plugin) each with a
  live preview strip (`App.tsx`, `schema.ts`, `README.md`, `package.json`,
  expanded `src/`, collapsed `docs/`) rendered in that theme.

### 6. Non-goals

- No server/DB changes (zero SQL; plugin manifest exposure via API is a
  follow-up — the console merge hook accepts contributions when surfaced).
- `KNOWN_FILE_EXTENSIONS` in `fileIcons.ts` stays byte-identical (prose
  autolinking depends on it).
- Held branches `mobile` (`c2cf985`), `e4d1c47` untouched; no push, no merge.

## Verification

1. `fileIconThemes.test.ts`: precedence (fileNames > extensions > default),
   two-level suffixes, folderNamesExpanded vs folderNames vs default,
   case-insensitivity, unknown-theme fallback to `vscode`, safe-URL guard,
   plugin merge/registration.
2. `packages/plugin-sdk/src/index.test.ts`: valid/invalid `IconThemeContribution`.
3. `fileLinks.test.ts` stays 100% green.
4. `pnpm -r build`, `pnpm -r typecheck`, `pnpm test` — all green.
5. Static audit: zero hardcoded hex/rgb/hsl in our `.ts`/`.tsx` (MIT pack SVG
   fill colors are full-color brand-style data, per Rule #3), zero native
   `<select>`, zero `window.confirm`.
