import { BarChart3, BookOpen, CalendarDays, Gauge, GitBranch, Home, Info, LayoutDashboard, MessageSquare, PenTool, Settings, StickyNote, Vault } from "lucide-react";
import { parseQuota } from "../api.js";
import {
  AboutModuleProvider,
  AboutNavSlot,
  AboutSubActionsHeaderSlot,
  AboutSubActionsSlot,
  AboutWorkspaceHeaderSlot,
  AboutWorkspaceSlot,
} from "../components/modules/AboutView.js";
import { DashboardView } from "../components/modules/DashboardView.js";
import {
  GitModuleProvider,
  GitNavHeaderSlot,
  GitNavSlot,
  GitWorkspaceHeaderSlot,
  GitWorkspaceSlot,
} from "../components/modules/GitModule.js";
import {
  SettingsModuleProvider,
  SettingsNavHeaderSlot,
  SettingsNavSlot,
  SettingsSubActionsSlot,
  SettingsWorkspaceHeaderSlot,
  SettingsWorkspaceSlot,
} from "../components/modules/SettingsModule.js";
import {
  NotesModuleProvider,
  NotesNavFooterSlot,
  NotesNavHeaderSlot,
  NotesNavSlot,
  NotesSubActionsHeaderSlot,
  NotesSubActionsSlot,
  NotesWorkspaceHeaderSlot,
  NotesWorkspaceSlot,
} from "../components/modules/NotesView.js";
import {
  CalendarModuleNavSlot,
  CalendarModuleProvider,
  CalendarModuleWorkspaceSlot,
} from "../components/modules/CalendarModule.js";
import {
  VaultModuleProvider,
  VaultNavFooterSlot,
  VaultNavHeaderSlot,
  VaultNavSlot,
  VaultSubActionsHeaderSlot,
  VaultSubActionsSlot,
  VaultWorkspaceHeaderSlot,
  VaultWorkspaceSlot,
} from "../components/modules/VaultView.js";
import {
  UiGuideModuleProvider,
  UiGuideNavFooterSlot,
  UiGuideNavHeaderSlot,
  UiGuideNavSlot,
  UiGuideSubActionsHeaderSlot,
  UiGuideSubActionsSlot,
  UiGuideWorkspaceHeaderSlot,
  UiGuideWorkspaceSlot,
} from "../components/modules/ui-guide/UiGuideView.js";
import {
  BenchmarksModuleProvider,
  BenchmarksNav,
  BenchmarksView,
  BenchmarksWorkspaceHeaderSlot,
} from "../components/modules/benchmarks/index.js";
import {
  BrainstormModuleProvider,
  BrainstormNav,
  BrainstormSubActionsSlot,
  BrainstormWorkspaceSlot,
} from "../components/modules/brainstorm/index.js";
import { UsageView } from "../components/modules/UsageView.js";
import { isRunning, isUnread } from "../lib/sidebar.js";
import type { ModuleBadge, NoodlecupModule } from "./types.js";

/**
 * Declarative module registry — the single seam for built-in and future
 * plugin modules. The shell renders `module.render(ctx)` and reads
 * `module.getBadge(ctx)`; there are zero `if (view === ...)` chains.
 * Register a new module with `registerModule(def)` and it automatically
 * joins the rail order, overflow menu, shortcuts, and prefs persistence.
 */
export const builtinModules: NoodlecupModule[] = [];

/** Live alias of the registry array (built-ins + any registered plugins). */
export const modules: NoodlecupModule[] = builtinModules;
export const registry: NoodlecupModule[] = builtinModules;

/** Add (or replace, by id) a module. Plugins use `category: "plugin"`. */
export function registerModule(def: NoodlecupModule): NoodlecupModule {
  const existing = builtinModules.findIndex((m) => m.id === def.id);
  if (existing >= 0) builtinModules[existing] = def;
  else builtinModules.push(def);
  return def;
}

export function getModules(): NoodlecupModule[] {
  return [...builtinModules].sort((a, b) => a.defaultOrder - b.defaultOrder);
}

export function getModule(id: string): NoodlecupModule | undefined {
  return builtinModules.find((m) => m.id === id);
}

export const getBuiltinModules = getModules;

function chatBadge(ctx: Parameters<NonNullable<NoodlecupModule["getBadge"]>>[0]): ModuleBadge | null {
  const running = ctx.threads.filter((t) => isRunning(t)).length;
  if (running > 0) {
    return { kind: "dot", tone: "attention", value: running, label: `${running} running thread${running === 1 ? "" : "s"}` };
  }
  const unread = ctx.threads.filter((t) => isUnread(t) && t.id !== ctx.activeThreadId).length;
  if (unread > 0) {
    return { kind: "dot", tone: "primary", value: unread, label: `${unread} unread thread${unread === 1 ? "" : "s"}` };
  }
  return null;
}

function dashboardBadge(ctx: Parameters<NonNullable<NoodlecupModule["getBadge"]>>[0]): ModuleBadge | null {
  const errors = ctx.threads.filter((t) => t.status === "error").length;
  if (errors === 0) return null;
  return { kind: "count", tone: "destructive", value: errors, label: `${errors} errored thread${errors === 1 ? "" : "s"}` };
}

function usageBadge(ctx: Parameters<NonNullable<NoodlecupModule["getBadge"]>>[0]): ModuleBadge | null {
  const hot = ctx.profiles.filter((p) => {
    const quota = parseQuota(p);
    return quota !== null && quota.usedPct >= 80;
  }).length;
  if (hot === 0) return null;
  return { kind: "dot", tone: "warning", value: hot, label: `${hot} quota${hot === 1 ? "" : "s"} at or above 80%` };
}

function gitBadge(ctx: Parameters<NonNullable<NoodlecupModule["getBadge"]>>[0]): ModuleBadge | null {
  const dirty = Object.values(ctx.gitStatuses).filter((s) => s.isGitRepo && s.dirty).length;
  if (dirty === 0) return null;
  return { kind: "count", tone: "neutral", value: dirty, label: `${dirty} dirty ${dirty === 1 ? "repo" : "repos"}` };
}

registerModule({
  id: "home",
  label: "Home",
  description: "Start a new thread",
  icon: Home,
  category: "core",
  defaultPinned: true,
  defaultOrder: 1,
  removable: true,
  hasThreadSidebar: true,
  shortcut: "1",
  render: (ctx) => ctx.renderHome?.() ?? null,
});

registerModule({
  id: "chat",
  label: "Chat",
  description: "Current thread conversation",
  icon: MessageSquare,
  category: "core",
  defaultPinned: true,
  defaultOrder: 2,
  // Core fallback: never removable, so the rail can never become empty.
  removable: false,
  hasThreadSidebar: true,
  shortcut: "2",
  getBadge: chatBadge,
  render: (ctx) => ctx.renderChat?.() ?? ctx.renderHome?.() ?? null,
});

registerModule({
  id: "dashboard",
  label: "Dashboard",
  description: "Projects and threads overview",
  icon: LayoutDashboard,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 3,
  removable: true,
  // Thread view nav keeps the 4-column layout intact (even when empty).
  hasThreadSidebar: true,
  shortcut: "3",
  getBadge: dashboardBadge,
  render: (ctx) => (
    <DashboardView
      projects={ctx.projects}
      profiles={ctx.profiles}
      threads={ctx.threads}
      gitStatuses={ctx.gitStatuses}
      openThread={ctx.openThread}
      startNewThread={ctx.startNewThread}
    />
  ),
});

registerModule({
  id: "usage",
  label: "Usage",
  description: "Quotas, context, and token usage",
  icon: Gauge,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 4,
  removable: true,
  // Thread view nav keeps the 4-column layout intact (even when empty).
  hasThreadSidebar: true,
  shortcut: "4",
  getBadge: usageBadge,
  render: (ctx) => (
    <UsageView
      profiles={ctx.profiles}
      threads={ctx.threads}
      threadContexts={ctx.threadContexts}
      openThread={ctx.openThread}
      refreshAll={ctx.refreshAll}
      onError={ctx.onError}
    />
  ),
});

registerModule({
  id: "notes",
  label: "Notes",
  description: "Quick text and checklist notes",
  icon: StickyNote,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 6,
  removable: true,
  hasThreadSidebar: false,
  shortcut: "6",
  wrapSlots: (children, ctx) => <NotesModuleProvider ctx={ctx}>{children}</NotesModuleProvider>,
  renderNav: () => <NotesNavSlot />,
  navHeader: () => <NotesNavHeaderSlot />,
  navFooter: () => <NotesNavFooterSlot />,
  workspaceHeader: () => <NotesWorkspaceHeaderSlot />,
  renderWorkspace: (ctx) => <NotesWorkspaceSlot ctx={ctx} />,
  renderSubActions: (ctx) => <NotesSubActionsSlot ctx={ctx} />,
  subActionsHeader: () => <NotesSubActionsHeaderSlot />,
  render: (ctx) => <NotesWorkspaceSlot ctx={ctx} />,
});

// Time, Date & Calendar module (docs/time-date-calendar-blueprint.md §6):
// unified calendar events + scheduled agent prompts in the configured zone.
registerModule({
  id: "calendar",
  label: "Calendar",
  description: "Events, working hours, and scheduled agent prompts",
  icon: CalendarDays,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 4,
  removable: true,
  hasThreadSidebar: false,
  wrapSlots: (children, ctx) => <CalendarModuleProvider ctx={ctx}>{children}</CalendarModuleProvider>,
  renderNav: () => <CalendarModuleNavSlot />,
  navHeader: () => null,
  workspaceHeader: () => null,
  renderWorkspace: () => <CalendarModuleWorkspaceSlot />,
  render: () => <CalendarModuleWorkspaceSlot />,
});

registerModule({
  id: "vault",
  label: "Vault",
  description: "Local markdown vault: browse, edit, archive",
  icon: Vault,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 7,
  removable: true,
  hasThreadSidebar: false,
  shortcut: "7",
  wrapSlots: (children, ctx) => <VaultModuleProvider ctx={ctx}>{children}</VaultModuleProvider>,
  renderNav: (ctx) => <VaultNavSlot ctx={ctx} />,
  navHeader: () => <VaultNavHeaderSlot />,
  navFooter: () => <VaultNavFooterSlot />,
  workspaceHeader: () => <VaultWorkspaceHeaderSlot />,
  renderWorkspace: () => <VaultWorkspaceSlot />,
  renderSubActions: (ctx) => <VaultSubActionsSlot ctx={ctx} />,
  subActionsHeader: () => <VaultSubActionsHeaderSlot />,
  render: () => <VaultWorkspaceSlot />,
});

registerModule({
  id: "benchmarks",
  label: "Benchmarks",
  description: "Public model leaderboards, suggestions, and live Artificial Analysis view",
  icon: BarChart3,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 8,
  removable: true,
  hasThreadSidebar: false,
  wrapSlots: (children, ctx) => <BenchmarksModuleProvider ctx={ctx}>{children}</BenchmarksModuleProvider>,
  renderNav: () => <BenchmarksNav />,
  navHeader: () => null,
  workspaceHeader: () => <BenchmarksWorkspaceHeaderSlot />,
  renderWorkspace: () => <BenchmarksView />,
  render: () => <BenchmarksView />,
});

// Dual-surface Brainstorm module (docs/brainstorm-dual-surface-blueprint.md
// §6.5): boards grouped by project in the nav, the shared full
// `<BrainstormSurface />` in the workspace, and a board inspector in Sub
// Actions. Selection follows the shell's `openBrainstormBoard` focus seam so
// the thread panel's "Open Full Board" lands on the exact same board.
registerModule({
  id: "brainstorm",
  label: "Brainstorm",
  description: "Visual boards: wireframes, flowcharts, decisions, and compiled sketches",
  icon: PenTool,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 8,
  removable: true,
  hasThreadSidebar: false,
  wrapSlots: (children, ctx) => <BrainstormModuleProvider ctx={ctx}>{children}</BrainstormModuleProvider>,
  renderNav: () => <BrainstormNav />,
  navHeader: () => null,
  workspaceHeader: () => null,
  renderWorkspace: () => <BrainstormWorkspaceSlot />,
  renderSubActions: () => <BrainstormSubActionsSlot />,
  render: () => <BrainstormWorkspaceSlot />,
});

registerModule({
  id: "ui-guide",
  label: "UI Guide",
  description: "Living reference for the 4-column shell and shared components",
  icon: BookOpen,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 8,
  removable: true,
  hasThreadSidebar: false,
  shortcut: "8",
  wrapSlots: (children) => <UiGuideModuleProvider>{children}</UiGuideModuleProvider>,
  renderNav: () => <UiGuideNavSlot />,
  navHeader: () => <UiGuideNavHeaderSlot />,
  navFooter: () => <UiGuideNavFooterSlot />,
  workspaceHeader: () => <UiGuideWorkspaceHeaderSlot />,
  renderWorkspace: () => <UiGuideWorkspaceSlot />,
  renderSubActions: () => <UiGuideSubActionsSlot />,
  subActionsHeader: () => <UiGuideSubActionsHeaderSlot />,
  render: () => <UiGuideWorkspaceSlot />,
});

registerModule({
  id: "settings",
  label: "Settings",
  description: "App settings inside the 4-column shell",
  icon: Settings,
  category: "builtin",
  // Reached via the Module Column footer Settings icon (and the overflow);
  // not pinned mid-rail so the everyday modules stay one glance away.
  defaultPinned: false,
  defaultOrder: 9,
  removable: true,
  hasThreadSidebar: false,
  shortcut: "9",
  wrapSlots: (children) => <SettingsModuleProvider>{children}</SettingsModuleProvider>,
  renderNav: () => <SettingsNavSlot />,
  navHeader: () => <SettingsNavHeaderSlot />,
  workspaceHeader: () => <SettingsWorkspaceHeaderSlot />,
  renderSubActions: (ctx) => <SettingsSubActionsSlot ctx={ctx} />,
  render: (ctx) => <SettingsWorkspaceSlot ctx={ctx} />,
});

registerModule({
  id: "git",
  label: "Git",
  description: "Repositories, branches, and worktrees",
  icon: GitBranch,
  category: "builtin",
  defaultPinned: true,
  defaultOrder: 5,
  removable: true,
  // Git-only Projects Nav Panel + Graph/Branches/Worktrees workspace
  // (blueprint §4) — the shell's thread sidebar is replaced by the module's
  // own nav, keeping the 4-column layout intact.
  hasThreadSidebar: false,
  shortcut: "5",
  getBadge: gitBadge,
  wrapSlots: (children, ctx) => <GitModuleProvider ctx={ctx}>{children}</GitModuleProvider>,
  renderNav: () => <GitNavSlot />,
  navHeader: () => <GitNavHeaderSlot />,
  workspaceHeader: () => <GitWorkspaceHeaderSlot />,
  renderWorkspace: () => <GitWorkspaceSlot />,
  render: () => <GitWorkspaceSlot />,
});

// Full-screen About workspace (blueprint §2.1): the Noodlecup logo in the
// Module Column footer opens this regular 4-column module — never a popup
// modal. Not pinned mid-rail; reached from the footer logo (and overflow).
registerModule({
  id: "about",
  label: "About",
  description: "Noodlecup concept, philosophy, and shortcuts",
  icon: Info,
  category: "builtin",
  defaultPinned: false,
  defaultOrder: 10,
  removable: true,
  hasThreadSidebar: false,
  wrapSlots: (children) => <AboutModuleProvider>{children}</AboutModuleProvider>,
  renderNav: () => <AboutNavSlot />,
  workspaceHeader: () => <AboutWorkspaceHeaderSlot />,
  renderWorkspace: () => <AboutWorkspaceSlot />,
  renderSubActions: () => <AboutSubActionsSlot />,
  subActionsHeader: () => <AboutSubActionsHeaderSlot />,
  render: () => <AboutWorkspaceSlot />,
});

export default builtinModules;
