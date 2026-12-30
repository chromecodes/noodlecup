import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { GitStatus, ProfileDiscovery, ProfileRecord, ProjectRecord, ThreadRecord, ThreadSettings } from "@noodlecup/domain";
import type { BrainstormUpdateEvent, HarnessInfo, ThreadContext } from "../api.js";
import type { OpenFileInPanelHandler } from "../components/FileReferenceLink.js";
import type { ThemeMode } from "../lib/prefs.js";
import type { FocusModePrefs } from "../lib/focusMode.js";
import type { SettingsSectionId } from "../components/settings/sections.js";

/** Where a rail module comes from: always-present core, built-in extra, or external plugin. */
export type ModuleCategory = "core" | "builtin" | "plugin";

export type ModuleBadgeTone = "primary" | "attention" | "warning" | "destructive" | "neutral";

export interface ModuleBadge {
  kind: "dot" | "count";
  tone: ModuleBadgeTone;
  value?: number;
  /** Accessible label, e.g. "3 running threads". */
  label: string;
}

/**
 * Everything a module view needs, handed down by the shell instead of prop
 * drilling through `App`. The first block is the stable plan contract;
 * the optional block is the seam for App-owned surfaces (home/chat render
 * closures, per-thread context cache, error/git-status callbacks).
 */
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
  // Optional shell seams (same reuse-the-shell philosophy):
  /** Per-thread context cache (active thread seeded by the shell; views may fetch the rest). */
  threadContexts?: Record<string, ThreadContext>;
  /** Workspace error sink so module-local fetches can surface failures honestly. */
  onError?: (message: string) => void;
  /** Sync a freshly fetched git status back into the shell (rail badges, other views). */
  onGitStatusChange?: (projectId: string, status: GitStatus) => void;
  /** App-owned Home surface (`NewThreadView` / no-profiles CTA). */
  renderHome?: () => ReactNode;
  /** App-owned Chat surface (Timeline + Composer + status bar / start page). */
  renderChat?: () => ReactNode;
  /** Insert text into the active Chat composer (e.g. Notes "send to chat"). */
  insertComposerText?: (text: string) => void;
  /** Server-synced Settings → Threads state. */
  threadSettings?: ThreadSettings;
  onUpdateThreadSettings?: (next: ThreadSettings) => void | Promise<unknown>;
  /** True when a Chat thread is active (send-to-chat targets the composer). */
  hasActiveThread?: boolean;
  // Settings seams: Settings is a regular `settings` module inside the
  // 4-column shell (Module Column stays visible), never a separate page.
  harnesses?: HarnessInfo[];
  secretBackend?: string;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
  /** Set the theme mode directly (Appearance section's 4-card selector). */
  onSetTheme?: (mode: ThemeMode) => void;
  /** Focus Mode preferences and updater (Settings → Appearance). */
  focusMode?: FocusModePrefs;
  onChangeFocusMode?: (next: FocusModePrefs) => void;
  settingsNotice?: string | null;
  onDismissSettingsNotice?: () => void;
  onSettingsChanged?: () => Promise<void>;
  /** Open the Settings module at a specific section. */
  openSettings?: (section?: SettingsSectionId) => void;
  /** P1 seam: live per-profile discovery results (Settings → Providers catalog). */
  discoveries?: Record<string, ProfileDiscovery>;
  /** P1 seam: profile ids with an in-flight discover request. */
  discoverLoading?: ReadonlySet<string>;
  /** Sync an explicit refresh back into the shared discovery cache (ModelSelector + Providers). */
  onDiscoveryUpdated?: (profileId: string, discovery: ProfileDiscovery) => void;
  /**
   * Bumped whenever the server broadcasts `mcp_server_updated` over `/ws`
   * (0.1 integration wiring) — Settings → Tools / Integrations listen to it
   * to refresh MCP server state live without a manual reload.
   */
  mcpServersTick?: number;
  /**
   * Bumped whenever the server broadcasts `brainstorm_updated` over `/ws`
   * (dual-surface blueprint §5) — Brainstorm surfaces re-fetch live.
   */
  brainstormTick?: number;
  /** Last `brainstorm_updated` payload — surfaces pulse on their own board only. */
  lastBrainstormUpdate?: BrainstormUpdateEvent | null;
  /** Open the standalone Brainstorm module focused on one board (thread-panel "Open Full Board"). */
  openBrainstormBoard?: (boardId: string) => void;
  /** The board the shell wants the Brainstorm module to focus (via `openBrainstormBoard`). */
  brainstormFocusBoardId?: string | null;
  /** Insert compiled sketch text into the active Chat composer ("Send to Thread"). */
  sendToComposer?: (text: string) => void;
  /**
   * Open a project file reference in the right-panel Files tab (shell-owned).
   * Modules prefer this seam when present; the Vault Cluster Map falls back to
   * embedding the same `FilesTab` component in the Sub Actions column when
   * the shell has not wired it yet (blueprint §2).
   */
  onOpenFileInPanel?: OpenFileInPanelHandler;
}

export interface NoodlecupModule {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  category: ModuleCategory;
  /** Visible directly on the rail by default (vs. starting in the `⋯` overflow). */
  defaultPinned: boolean;
  defaultOrder: number;
  /** False for the core fallback (`chat`) so the user can never lock themselves out. */
  removable: boolean;
  /** Whether the middle thread sidebar is offered while this module is active. */
  hasThreadSidebar: boolean;
  /** Default ordinal label (shown as `⌘1`…`⌘5`); runtime shortcuts follow visible order. */
  shortcut?: string;
  getBadge?: (ctx: ModuleContext) => ModuleBadge | null;
  render: (ctx: ModuleContext) => ReactNode;
  /**
   * Canonical 4-column shell slots (blueprint §2). All optional: legacy
   * modules keep using `render` for the Module Workspace Column, while
   * slot-based modules fill the Module Nav / Sub Actions columns and each
   * column's Top Bar / Footer Bar through these seams.
   */
  renderNav?: (ctx: ModuleContext) => ReactNode;
  renderWorkspace?: (ctx: ModuleContext) => ReactNode;
  renderSubActions?: (ctx: ModuleContext) => ReactNode;
  navHeader?: (ctx: ModuleContext) => ReactNode;
  navFooter?: (ctx: ModuleContext) => ReactNode;
  workspaceHeader?: (ctx: ModuleContext) => ReactNode;
  workspaceFooter?: (ctx: ModuleContext) => ReactNode;
  subActionsHeader?: (ctx: ModuleContext) => ReactNode;
  subActionsFooter?: (ctx: ModuleContext) => ReactNode;
  /**
   * Optional provider wrapping the whole shell for this module, so slot
   * components (Nav/Workspace/Sub Actions) can share state via context
   * without prop drilling through the shell.
   */
  wrapSlots?: (children: ReactNode, ctx: ModuleContext) => ReactNode;
}
