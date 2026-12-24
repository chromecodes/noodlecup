# Noodlecup 4-Column Shell, UI Guide, Notes & Vault Blueprint

**Status:** Plan ready for execution — **assigned to `acp-opencode / opencode/muse-ember-1.1-free` (`max`)**
**References:** BB Plugin Guide (`https://getbb.app/plugin-guide` slot/card layout concept), Google Keep (`keep.google.com` simplicity), Obsidian (markdown vault tree + preview + archive/delete).
**Goal:** Establish Noodlecup's **permanent 4-column shell architecture and shared terminology**, remove the native Electron `File / Edit / View / Window` menu bar, fold **Settings** into the 4-column shell (never a separate page!), and ship **3 first-class modules**: **UI Guide**, **Notes**, and **Vault**.

---

## 1. Immediate Bug Fix — Remove Electron Native Menu Bar

- **`apps/desktop/src/main.ts`:**
  - Call `Menu.setApplicationMenu(null)` before creating the main window (removes the `File, Edit, View, Window, Help` bar cleanly on Linux/Windows).
  - Pass `autoHideMenuBar: true` on `BrowserWindow` and call `win.setMenuBarVisibility(false)`.
  - Ensure `before-input-event` continues forwarding app shortcuts (`Ctrl/Cmd+B`, `Ctrl/Cmd+J`, `Ctrl/Cmd+1..9`, reload in dev `Ctrl+Shift+R`, DevTools `F12`/`Ctrl+Shift+I`).

---

## 2. Canonical 4-Column Shell & Standard Terminology

Every module — **Home, Chat, Settings, Dashboard, Usage, Git, Notes, Vault, UI Guide** — renders inside **one unified 4-column shell**. Use these exact names in code, docs, UI Guide, and conversations:

| # | Canonical Name | Slot ID | Behavior | Top Bar | Footer Bar |
|---|---|---|---|---|---|
| 1 | **Module Column** | `module-column` | Fixed width (`48px`), always visible in every view. Houses module icons, overflow, and footer icons (Settings, Theme). | Optional brand/status slot | Settings, Theme toggle |
| 2 | **Module Nav Column** | `module-nav` | Expandable/collapsible (`Ctrl/Cmd+B`), **drag-resizable width** (e.g. `180–420px`, persisted **per module**). | Module title / primary action (e.g., `+ New thread`, `+ New note`) | Module-specific footer (e.g., provider quota strip in Chat, note count in Notes, disk size in Vault) |
| 3 | **Module Workspace Column** | `module-workspace` | Main flexible workspace (`min-w-[320px]`, adjusts smoothly as Nav / Sub Actions resize). Executes the module's primary purpose. | Contextual header (e.g., thread title + Open in App + Sub Actions toggle in Chat; section heading in Settings) | Composer/status bar in Chat; quick status/actions in other modules |
| 4 | **Module Sub Actions Column** | `module-sub-actions` | Expandable/collapsible (`Ctrl/Cmd+J`), **drag-resizable width** (`280–760px`, persisted **per module**). Hosts secondary tools & inspectors for the active module. | Tab bar / `+ New Tab` menu / collapse toggle | Optional contextual readout |

### Key shell invariants
1. **Settings is NOT a separate page:** clicking Settings in the **Module Column** simply activates the `settings` module:
   - **Module Column:** stays visible (Settings icon highlighted).
   - **Module Nav Column:** renders Settings section navigation (`General`, `Providers`, `Appearance`, `Keyboard`, `Updates`, `Help & Community`).
   - **Module Workspace Column:** renders the active Settings section (`max-w-3xl` content).
   - **Module Sub Actions Column:** collapses by default for Settings (or hosts optional preview/help/diagnostics when opened).
2. **Independent per-module column state (`apps/console/src/lib/shellLayoutPrefs.ts` + tests):**
   - Versioned `localStorage` key `noodlecup:shell-layout` storing `{ navOpen, navWidth, subActionsOpen, subActionsWidth }` keyed by `moduleId` (with sensible defaults per module).
   - Chat keeps its existing **per-thread** Sub Actions tab memory (`rightPanelPrefs.ts`!) while width/open state stay independently adjustable per module.
3. **Zero duplication:** extract **one** reusable **`FourColumnShell.tsx`** + **`ColumnResizeHandle.tsx`** + **`ColumnHeader.tsx`** + **`ColumnFooter.tsx`** in `apps/console/src/components/shell/` and wire ALL modules through the extended `NoodlecupModule` interface (`renderNav`, `renderWorkspace`, `renderSubActions`, `navHeader`, `navFooter`, `workspaceHeader`, `workspaceFooter`, `subActionsHeader`, `subActionsFooter` — all optional slots!).
4. **Native `WebContentsView` compatibility:** keep `BrowserTab` working seamlessly inside **Module Sub Actions Column** — resizing any column automatically updates `WebContentsView` bounds via the existing `ResizeObserver`.

---

## 3. Deliverable 1 — UI Guide Module (`ui-guide`, inspired by BB Plugin Guide)

A built-in, interactive **living reference** inside the 4-column shell that establishes shared terminology between user and agents:

- **Module Nav Column:** section list (`Overview & Anatomy`, `4-Column Slots`, `Module Contract`, `Theme & Typography`, `Component Catalog`, `Shortcuts & Actions`).
- **Module Workspace Column:**
  - **Interactive 4-Column Anatomy Map:** miniature live wireframe of the 4 columns (each with its Top Bar & Footer Bar!). Hovering or clicking any column/bar highlights it, shows its exact canonical name (with `<CopyButton>` so the user can paste `"Module Sub Actions Column"` straight into chat!), slot ID, resize bounds, shortcut, and code file path.
  - **Module Contract Card:** shows the TypeScript `NoodlecupModule` slot interface and how new modules plug in cleanly.
  - **Theme & Typography Swatches:** live preview of the strict 3-tone zinc palette (dark `950/900/850`, light `100/50/200`) + active App vs Workbench font tokens (`--nc-app-*`, `--nc-workbench-*`).
  - **Reusable Component Catalog:** live mini examples of Noodlecup's shared components (`Button`, `Select`, `Card`, `Badge`, `CopyButton`, `ProviderIcon`, `PermissionSelector`, `MarkdownRenderer`, `RichTable`, `ChartBlock`, `CalloutBlock`).
- **Module Sub Actions Column:** shows the **selected slot/component inspector** (props, file path, copyable reference snippet, "Copy name" button).
- Data-driven registry (`apps/console/src/components/modules/ui-guide/catalog.ts`) — zero duplicated docs drifting from reality!

---

## 4. Deliverable 2 — Notes Module (`notes`, inspired by Google Keep — keep it simple!)

A **fast, lightweight, clutter-free** note taker. Do **NOT** overcomplicate it (no rich Notion block editor, no heavy canvas, no complex databases):

- **Data model (`packages/domain/src/schemas.ts` + `packages/db/` `notes` table + idempotent migration + `NotesRepository`):**
  - `id`, `title` (optional), `body` (plain text or checklist items), `kind` (`"text" | "checklist"`), `checklistItems` (JSON `Array<{ id, text, done }>`), `pinned` (boolean), `archived` (boolean), `tags` (string array JSON), `projectId` (nullable — optional project association), `createdAt`, `updatedAt`.
  - REST API in `apps/server/src/app.ts`: `GET /api/notes?archived=&tag=&q=&projectId=`, `POST /api/notes`, `PATCH /api/notes/:id`, `DELETE /api/notes/:id`.
- **Layout inside the 4-column shell:**
  - **Module Nav Column:** calm filters (`All Notes`, `Pinned`, `Checklist`, `Archive`) + dynamic **Tags** list with counts + quick `+ New note` button.
  - **Module Workspace Column:**
    - Top search bar (`Filter notes…`).
    - Single clean **Google Keep-style quick-capture bar** ("Take a note…", click expands title + body or checklist toggle + tag chips; Enter/Save creates instantly!).
    - Responsive card grid: **Pinned** section on top, **Others** below. Calm 3-tone zinc cards (no loud rainbow colors!), inline edit dialog/expand, checkbox toggling straight on the card, hover actions: **Pin**, **Archive/Unarchive**, **Copy**, **Delete** (confirm).
  - **Module Sub Actions Column:** collapsed by default; when open, shows **Note Details / Export** (copy as Markdown, send note text straight to a Chat thread!).

---

## 5. Deliverable 3 — Vault Module (`vault`, inspired by Obsidian)

A clean **local markdown & temporary-artifact vault** where users inspect, edit, **archive**, and **delete** generated markdown files, plans, blueprints, scratch outputs, and stored temporary data:

- **Safe server-backed Vault API (`apps/server/src/runtime/vault-service.ts` + unit tests + routes in `app.ts`):**
  - Rooted strictly inside allowlisted directories (zero path traversal `..` escapes — resolved realpath prefix check!):
    - `vault` (user-curated notes/artifacts at `~/.noodlecup/vault/`)
    - `scratch` (temporary agent scratch data at `~/.noodlecup/scratch/`)
    - `archive` (`~/.noodlecup/vault/.archive/` — non-destructive archive target!)
    - Optional read/browse of active project's `docs/` folder (clearly badged `project docs`, archive/delete guarded to require explicit confirm!).
  - Endpoints:
    - `GET /api/vault/tree?source=&projectId=&includeArchived=` → nested file tree + size/mtime metadata.
    - `GET /api/vault/file?source=&path=` → file content, frontmatter/stats (lines, words, bytes, modified time).
    - `PUT /api/vault/file` → save edited markdown / create new `.md` note.
    - `POST /api/vault/archive` → moves file into `.archive/` (reversible, preserves original source metadata).
    - `POST /api/vault/restore` → restores archived file back to its original folder.
    - `DELETE /api/vault/file?source=&path=` → permanent delete (only allowed inside allowlisted vault/scratch/archive paths; refuses symlink escapes & directories outside root!).
- **Layout inside the 4-column shell (Obsidian feel):**
  - **Module Nav Column:** source switcher (`Vault`, `Scratch`, `Archive`, `Project Docs` using shadcn `Select`), search filter, `+ New Note`, collapsible folder/file tree with tiny file-type icons & archive badge.
  - **Module Workspace Column:**
    - Clean top bar with file path breadcrumb, **Preview | Split | Edit** toggle, **Copy**, **Archive/Restore**, **Delete** (with confirmation dialog!).
    - **Preview:** reuses Noodlecup's existing **`MarkdownRenderer`** (mermaid, charts, math, callouts, tables, code diff tints!).
    - **Edit:** calm monospace editor with auto-save/Ctrl+S save + dirty dot indicator.
  - **Module Sub Actions Column:** **File Inspector** (outline headings parsed with `headingSections.ts`, word/line/byte count, modified time, backlinks/wiki-links `[[other-note]]` detected by pure helper!).

---

## 6. Clean Code & Invariants

- **Zero hardcoded hex colors** in any new/edited console files (strict 3-tone zinc OKLCH CSS tokens).
- **Zero native `<select>`** — use `apps/console/src/components/ui/select.tsx`.
- **Zero SQL outside `packages/db/`** (`notes` table follows exact Drizzle schema + `migrations.ts` + `node:sqlite` repo split).
- **Reuse everything:** `MarkdownRenderer`, `CopyButton`, `Button`, `Card`, `Dialog`, `Input`/`Textarea`, `Select`, `headingSections.ts`, `ModuleRegistry`, `railPrefs.ts`.
- **Keep all 683+ existing tests green** + add unit tests for:
  - `shellLayoutPrefs.test.ts`
  - `notes` DB repo + server CRUD tests
  - `vault-service.test.ts` (tree, read/write, archive/restore, delete, path-traversal/symlink rejection!)
  - `vaultLinks.test.ts` (Obsidian-style `[[wiki-link]]` & heading outline pure helper)
- **Default rail order:** keep existing modules intact and add `notes`, `vault`, `ui-guide` cleanly in `modules/registry.tsx` (all customizable via `CustomizeRailDialog`!).
- **Do NOT touch `mobile` / `e4d1c47`**, do NOT push or merge into `main`. Make clean logical commits per milestone on the worktree branch!
