# Mini Activity Rail & Customizable Modules — Full UI Plan

> **Status:** Plan only — no implementation started.
> **Design alignment:** Strict 3-tone zinc theme (`950` workspace / `900` chrome / `850` borders), BB-style minimal chrome, zero hardcoded hex colors, zero `if/else` module sprawl.

---

## 1. Shell Layout (3-Pane Architecture)

```text
┌────┬──────────────────┬───────────────────────────────────────────────┐
│Rail│ Thread Sidebar   │ Main Workspace (zinc-950)                     │
│48px│ 260px (optional) │                                               │
├────┼──────────────────┤                                               │
│ ◧  │ ⊕ New thread     │  Active module renders here:                  │
│────│                  │   • Home       → NewThreadView (centered)     │
│ ⌂  │ Pinned           │   • Chat       → Timeline + Composer + Status │
│ 💬 │  ...             │   • Dashboard  → Projects/threads overview    │
│ ▦  │ Threads          │   • Usage      → Quotas, context, tokens      │
│ ◔  │  ...             │   • Git        → Repos, branches, worktrees   │
│ ⎇  │ noodlecup        │   • (Plugins)  → Registered via same seam     │
│    │  ...             │                                               │
│────│                  │                                               │
│ ⋯  │                  │                                               │
│ ⚙  │                  │                                               │
│ ☾  │                  │                                               │
└────┴──────────────────┴───────────────────────────────────────────────┘
```

### Far-Left Mini Activity Rail (`apps/console/src/components/ActivityRail.tsx`)
- **Width:** Fixed `w-12` (`48px`), `shrink-0`, vertical flex column.
- **Surface:** `bg-[var(--sidebar)]` (**zinc-900**), right divider `border-r border-[var(--sidebar-border)]` (**zinc-850**).
- **Top pinned slot (not removable):**
  - `PanelLeft` — toggles the middle thread sidebar (enabled when the active module supports a sidebar, or switches to Chat + opens it).
  - Thin horizontal seam (`border-b border-[var(--border-seam)]`).
- **Middle scrollable customizable module list:**
  - Icon-only `h-9 w-9` rounded-lg buttons centered horizontally with `gap-1`.
  - **Active state:** `bg-[var(--state-active)] text-[var(--foreground)]` + crisp `2px` vertical left accent indicator (`bg-[var(--primary)]`, `rounded-full`).
  - **Inactive state:** `text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]`.
  - **Badges:** optional tiny top-right badge dot/count (`bg-[var(--attention)]` for running/needs-approval, `bg-[var(--destructive)]` for errors, muted count pill on Git when dirty repos exist).
  - **Overflow:** hidden or demoted modules stay reachable under the **`⋯`** button right below the list.
- **Bottom pinned utility slots:**
  - `⋯` (**More / Customize modules**) — opens hidden modules + customize popover/dialog.
  - `Settings` (**Providers & Settings**) — opens existing `ProvidersView` (or Settings view later).
  - `Sun` / `Moon` — theme toggle (moved here from the middle sidebar footer so the sidebar stays pure!).

### Responsive / Future Mobile Compatibility
- At `<768px` (when the held `mobile` branch is eventually merged), the exact same `visibleModules` list can render as a compact bottom tab bar (max 5 primary icons + `⋯`), sharing 100% of module state and customization prefs.

---

## 2. Core Built-In Modules & Plugin Registry

Every rail button is driven by a **declarative module registry** (`apps/console/src/modules/registry.ts`) — zero hardcoded `if (view === ...)` chains in `App.tsx`.

### Default Built-In Modules (Initial Order)
| Order | ID | Label | Icon (`lucide-react`) | Category | Sidebar Behavior | Badge Signal |
|---|---|---|---|---|---|---|
| 1 | `home` | Home | `Home` | `core` | Collapsible thread sidebar | none |
| 2 | `chat` | Chat | `MessageSquare` | `core` | Thread sidebar open by default | running dot / unread dot |
| 3 | `dashboard` | Dashboard | `LayoutDashboard` | `builtin` | Full-width workspace (no thread sidebar) | error count if `> 0` |
| 4 | `usage` | Usage | `Gauge` | `builtin` | Full-width workspace | warning dot if any quota ≥80% |
| 5 | `git` | Git | `GitBranch` | `builtin` | Full-width workspace | dirty repo count if `> 0` |

### Module Contract (`apps/console/src/modules/types.ts`)
```ts
export type ModuleCategory = "core" | "builtin" | "plugin";

export interface ModuleBadge {
  kind: "dot" | "count";
  tone: "primary" | "attention" | "warning" | "destructive" | "neutral";
  value?: number;
  label: string;
}

export interface ModuleContext {
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  gitStatuses: Record<string, GitStatus>;
  // Actions exposed to modules without prop drilling:
  openThread: (threadId: string) => void;
  startNewThread: (projectId?: string | null) => void;
  openProviders: () => void;
  refreshAll: () => Promise<void>;
}

export interface NoodlecupModule {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  category: ModuleCategory;
  defaultPinned: boolean;      // visible directly on the rail by default
  defaultOrder: number;
  removable: boolean;          // false for core fallback (`chat`)
  hasThreadSidebar: boolean;
  shortcut?: string;           // e.g. "1".."5" (mapped to Ctrl/Cmd+1..5)
  getBadge?: (ctx: ModuleContext) => ModuleBadge | null;
  render: (ctx: ModuleContext) => ReactNode;
}
```

### Future Plugin Seam
- Built-in modules register via `registerModule(def)`.
- Future external/local plugins (manifest-driven UI panels, orchestration module, IDE module, etc.) will register into the exact same array with `category: "plugin"`, reusing the same icon slot, overflow menu, ordering, hide/show toggles, and persistence layer.

---

## 3. User Customization UX

Users can customize the rail via:
- Clicking **`⋯`** → **Customize sidebar…** at the bottom of the rail, **or**
- **Right-clicking** any icon (or empty space) on the rail.

### Customize Modules Dialog (`apps/console/src/components/CustomizeRailDialog.tsx`)
Clean Base UI `Dialog` (zinc-900 surface, zinc-850 borders):
1. **Visible on Rail** section:
   - Each module row shows: drag handle / `↑ ↓` reorder buttons, icon, label + short description, category badge (`Core` / `Built-in` / `Plugin`), and **Pinned / Visible** toggle switch.
   - Guardrail: at least one `core` module (`chat` or `home`) must stay enabled so the user can never lock themselves out.
2. **Hidden / Overflow** section:
   - Hidden modules remain one click away inside the `⋯` menu, with a quick `+ Show on rail` action.
3. **Startup Module** selector:
   - Choose which module opens on fresh app load (`Home`, `Chat`, `Dashboard`, or `Last active`).
4. **Show Badges** toggle (on/off globally).
5. **Reset to Defaults** button.

### Persistence (`apps/console/src/lib/railPrefs.ts`)
Stored safely in `localStorage` under `noodlecup:rail-config` (versioned JSON schema, graceful fallback if malformed or storage throws — future backend sync seam keyed by `actorId`):
```ts
export interface RailPrefs {
  version: 1;
  order: string[];           // ordered module IDs
  hidden: string[];          // module IDs moved off rail into overflow
  startupModule: string;     // module ID or "last"
  lastActiveModule: string;
  showBadges: boolean;
}
```
- Unknown future plugin IDs remain preserved in `order`/`hidden` (never deleted when a plugin is temporarily disabled).
- Newly added modules automatically append in `defaultOrder` without wiping the user's custom arrangement.

---

## 4. Module-by-Module Workspace UI Specs

### 4.1 Home (`home`)
- Reuses existing **`NewThreadView`** (centered brand + heading, shared `<Composer>`, fixed-width project & branch pills, `<PermissionSelector>`).
- Thread sidebar visible by default (collapsible).

### 4.2 Chat (`chat`)
- Reuses existing **`Timeline`** (readable BB-style loops, shimmering `Cooking…` / `Working…` loader) + **`Composer`** + **`ComposerStatusBar`** (Project · Branch selector · Worktree info · Permission selector · Context donut).
- Thread sidebar visible by default (collapsible).
- Clicking a thread from *any* module (`Dashboard`, `Git`, `Home`) automatically switches to `chat` and focuses that thread.

### 4.3 Dashboard (`dashboard`) — `apps/console/src/components/modules/DashboardView.tsx`
- **Header:** `"Dashboard"` + quick `+ New Thread` button.
- **KPI row (4 calm zinc-900 cards, zero clutter):**
  - `Running` (active turns)
  - `Needs Attention` (pending permissions / unread)
  - `Errors` (errored threads)
  - `Projects` (configured repos)
- **Active & Recent Threads panel:** clickable rows grouped by urgency (`Needs Approval → Running → Error → Recent`) — clicking opens in `Chat`.
- **Projects Overview grid:** compact cards showing project name, `compactPath`, live git branch + dirty dot, thread count, and hover `New thread in project`.

### 4.4 Usage (`usage`) — `apps/console/src/components/modules/UsageView.tsx`
- **Header:** `"Usage"` + Refresh button.
- **Provider Accounts & Quotas section:** cards reusing `<ProviderIcon>` + `parseQuota(profile)` progress bars (honest `"Quota not reported"` when unavailable — never fabricates!).
- **Thread Context Usage table:** lists active/recent threads with `<ContextDonut>`, model name, `used / limit` (honestly prefixed with `~` when estimated), and last-compacted time. Clicking a row jumps directly into that thread.
- **Aggregate Summary:** honest note separating *harness-reported* vs *estimated* counts.

### 4.5 Git (`git`) — `apps/console/src/components/modules/GitView.tsx`
- **Header:** `"Git"` + Refresh all button + filter pills (`All repos` / `Dirty only` / `Worktrees`).
- **Project Repo Cards** (reusing `GET /api/projects/:id/git/status` + `<GitBranchSelector>`):
  - Project name + `rootPath` tooltip
  - Live branch selector (switch branch / create branch with 409 dirty guard)
  - Worktree badge (`worktree: <label>` or `main checkout`)
  - Clean / Dirty status pill (`N changed files`) + `↑ahead ↓behind` indicators
  - Quick action: `Start thread here`
- **Non-git projects:** grouped quietly in a collapsed `"Non-git folders"` footer list.
- *(Future seam clearly marked for Phase 2 Git Client: diff viewer, stage/commit, push/pull, create/remove worktrees.)*

---

## 5. Accessibility, Keyboard & Visual Rules
- **3-Tone Zinc Tokens Only:** rail `zinc-900`, workspace `zinc-950`, borders `zinc-850`, soft white lower-variation text. Zero hardcoded hex colors.
- **Labels & Tooltips:** Every icon-only button carries `aria-label`, `aria-current="page"` when active, and a crisp tooltip showing `"Label (⌘1)"`.
- **Keyboard Shortcuts:** `Ctrl/Cmd + 1..5` switches to the Nth visible rail module; `Ctrl/Cmd + B` toggles the thread sidebar.
- **Focus States:** `focus-visible:ring-2 focus-visible:ring-[var(--ring)]` on every button.
- **Zero Layout Shift:** Fixed `w-12` rail width; fixed `h-9 w-9` icon buttons; sidebar toggles cleanly with zero jump inside module content.

---

## 6. Phased Implementation Plan (When Approved)

| Phase | Scope | Key Files |
|---|---|---|
| **1 — Core Shell & Registry** | Module types, registry, pure `railPrefs` helper + unit tests, `<ActivityRail>`, wire into `App.tsx` (reusing existing `Home`, `Chat`, `ProvidersView`) | `src/modules/{types,registry}.ts`, `src/lib/railPrefs.ts(+test)`, `src/components/ActivityRail.tsx`, `src/App.tsx`, `src/components/Sidebar.tsx` |
| **2 — Customize Rail UX** | `<CustomizeRailDialog>`, `⋯` overflow menu, right-click context menu, startup module preference, reorder/hide/show/reset | `src/components/CustomizeRailDialog.tsx`, `src/components/ActivityRail.tsx` |
| **3 — Dashboard Module** | KPI strip, urgency-sorted thread queue, project health grid | `src/components/modules/DashboardView.tsx` |
| **4 — Usage Module** | Quota cards, context-fill table reusing `ContextDonut`, honest estimate labeling | `src/components/modules/UsageView.tsx` |
| **5 — Git Module** | Multi-repo status cards reusing `GitBranchSelector`, dirty/worktree filters, quick new-thread action | `src/components/modules/GitView.tsx` |

Each phase stays small, independently testable, and leaves the app working cleanly at every commit.

---

## 7. Open Decisions Before Building
1. **Thread sidebar on `Home`:** Keep it visible on `Home` (default open, collapsible), or hide it on `Home` for a full-centered start screen?
2. **Default startup module:** Open on **`Home`** (`NewThreadView`), **`Chat`** (last active thread), or **`Dashboard`**?
3. **Module order:** Is `Home → Chat → Dashboard → Usage → Git` right, or do you want `Dashboard → Home → Chat → Usage → Git`?
4. **Rail footer:** Move theme toggle (`Sun`/`Moon`) and `Providers` (`Settings`) onto the bottom of the mini rail (leaving the thread sidebar 100% pure like BB), yes?
5. **Customization persistence:** `localStorage` first (instant, zero DB migration), then server-backed `actor_preferences` later — okay?
