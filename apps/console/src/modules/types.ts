import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { GitStatus, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import type { ThreadContext } from "../api.js";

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
}
