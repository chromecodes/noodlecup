import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import {
  MODULE_COLUMN_WIDTH,
  NAV_MAX_WIDTH,
  NAV_MIN_WIDTH,
  SUB_ACTIONS_MAX_WIDTH,
  SUB_ACTIONS_MIN_WIDTH,
  type ModuleShellLayout,
} from "../../lib/shellLayoutPrefs.js";
import { ColumnFooter } from "./ColumnFooter.js";
import { ColumnHeader } from "./ColumnHeader.js";
import { ColumnResizeHandle } from "./ColumnResizeHandle.js";

/** Canonical slot ids for the permanent 4-column shell. */
export const SHELL_SLOTS = {
  moduleColumn: "module-column",
  moduleNav: "module-nav",
  moduleWorkspace: "module-workspace",
  moduleSubActions: "module-sub-actions",
} as const;

export const SHELL_COLUMN_NAMES = {
  moduleColumn: "Module Column",
  moduleNav: "Module Nav Column",
  moduleWorkspace: "Module Workspace Column",
  moduleSubActions: "Module Sub Actions Column",
} as const;

export interface FourColumnShellProps {
  /** Module Column content (the activity rail; fixed 48px, always visible). */
  moduleColumn: ReactNode;
  /** Module Column Top Bar slot (optional brand/status). */
  moduleColumnHeader?: ReactNode;
  /** Module Column Footer Bar slot (Settings, Theme toggle live in the rail itself). */
  moduleColumnFooter?: ReactNode;
  /** Module Nav Column body (`renderNav` slot). Hidden when null or nav closed. */
  nav?: ReactNode;
  navHeader?: ReactNode;
  navFooter?: ReactNode;
  /** Module Workspace Column body (`renderWorkspace`/`render` slot). */
  workspace: ReactNode;
  workspaceHeader?: ReactNode;
  workspaceFooter?: ReactNode;
  /** Module Sub Actions Column body (`renderSubActions` slot / RightPanel). Hidden when null or closed. */
  subActions?: ReactNode;
  subActionsHeader?: ReactNode;
  subActionsFooter?: ReactNode;
  /** Effective per-module layout (widths clamped by shell prefs). */
  layout: ModuleShellLayout;
  /** Persist a layout patch for the active module. */
  onLayoutChange: (patch: Partial<ModuleShellLayout>) => void;
  /** Focus Mode: optionally hide the 48px Module Column / Activity Rail. */
  hideModuleColumn?: boolean;
  /** Module Nav Column resize border is locked (width frozen). */
  navLocked?: boolean;
  /** Module Sub Actions Column resize border is locked (width frozen). */
  subActionsLocked?: boolean;
  /** Toggle the Nav width lock (renders the Lock/Unlock icon on the border). */
  onToggleNavLock?: () => void;
  /** Toggle the Sub Actions width lock (renders the Lock/Unlock icon on the border). */
  onToggleSubActionsLock?: () => void;
  /** Render as a mobile single-pane shell with bottom dock and slide-over drawers (default false). */
  mobile?: boolean;
}

/**
 * The one canonical Noodlecup shell: Module Column (fixed 48px) ·
 * Module Nav Column (Ctrl/Cmd+B, drag-resizable 180–420px, widths shared
 * across unlocked modules) · Module Workspace Column (flexible) · Module Sub
 * Actions Column (Ctrl/Cmd+J, drag-resizable 280–760px, widths shared across
 * unlocked modules). Every module renders through this shell; each column
 * owns a Top Bar and Footer Bar slot. The Top Bars are **always** rendered
 * (even when their slot content is empty) so their `border-b` hairlines form
 * ONE continuous strip across the entire window; the resize borders carry
 * Lock/Unlock icons that freeze widths individually per module. Resizing any
 * column reflows the workspace, which automatically resyncs the native
 * `WebContentsView` bounds inside Chat's Sub Actions via the existing
 * `ResizeObserver` in `BrowserTab`.
 *
 * When `mobile` is `true`, renders the same four slots as a full-screen
 * workspace above a bottom navigation dock (`moduleColumn`), with `nav` and
 * `subActions` presented as accessible slide-over drawers.
 */
export function FourColumnShell({
  moduleColumn,
  moduleColumnHeader,
  moduleColumnFooter,
  nav,
  navHeader,
  navFooter,
  workspace,
  workspaceHeader,
  workspaceFooter,
  subActions,
  subActionsHeader,
  subActionsFooter,
  layout,
  onLayoutChange,
  hideModuleColumn = false,
  navLocked,
  subActionsLocked,
  onToggleNavLock,
  onToggleSubActionsLock,
  mobile = false,
}: FourColumnShellProps) {
  const showNav = layout.navOpen && nav !== null && nav !== undefined;
  const showSubActions = layout.subActionsOpen && subActions !== null && subActions !== undefined;
  const isNavLocked = navLocked ?? layout.navLocked;
  const isSubActionsLocked = subActionsLocked ?? layout.subActionsLocked;

  useEffect(() => {
    if (!mobile || (!showNav && !showSubActions)) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (showSubActions) {
        onLayoutChange({ subActionsOpen: false });
      } else if (showNav) {
        onLayoutChange({ navOpen: false });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobile, showNav, showSubActions, onLayoutChange]);

  if (mobile) {
    const closeDrawers = () => {
      const patch: Partial<ModuleShellLayout> = {};
      if (showNav) patch.navOpen = false;
      if (showSubActions) patch.subActionsOpen = false;
      onLayoutChange(patch);
    };

    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-[var(--background)] pt-[env(safe-area-inset-top)] text-[var(--foreground)]">
        {/* Workspace — full-screen primary pane without desktop min-width clipping */}
        <section
          data-slot={SHELL_SLOTS.moduleWorkspace}
          data-column={SHELL_COLUMN_NAMES.moduleWorkspace}
          aria-label={SHELL_COLUMN_NAMES.moduleWorkspace}
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--background)]"
        >
          {/* Mobile-only: `h-auto min-h-10` lets a wrapping module workspace header
              (e.g. Git's title + branch selector + tabs) grow the bar instead of
              clipping inside the fixed desktop `h-10` strip. */}
          <ColumnHeader label="Module Workspace Column top bar" className="h-auto min-h-10 px-0 py-0">
            {workspaceHeader}
          </ColumnHeader>
          <div className="flex min-h-0 flex-1 flex-col">{workspace}</div>
          <ColumnFooter label="Module Workspace Column footer bar">{workspaceFooter}</ColumnFooter>
        </section>

        {/* Bottom Navigation Bar — hosts the horizontal ActivityRail */}
        <section
          data-slot={SHELL_SLOTS.moduleColumn}
          data-column={SHELL_COLUMN_NAMES.moduleColumn}
          aria-label={SHELL_COLUMN_NAMES.moduleColumn}
          className="shrink-0 border-t border-[var(--sidebar-border)] bg-[var(--sidebar)] pb-[env(safe-area-inset-bottom)]"
        >
          {moduleColumn}
        </section>

        {/* Single backdrop behind any active mobile drawer/sheet */}
        {showNav || showSubActions ? (
          <button
            type="button"
            aria-label={showSubActions ? "Close sub actions" : "Close navigation"}
            onClick={closeDrawers}
            className="fixed inset-0 z-40 bg-black/50"
          />
        ) : null}

        {/* Left slide-over navigation drawer */}
        {showNav ? (
          <section
            data-slot={SHELL_SLOTS.moduleNav}
            data-column={SHELL_COLUMN_NAMES.moduleNav}
            role="dialog"
            aria-modal="true"
            aria-label={SHELL_COLUMN_NAMES.moduleNav}
            className="fixed inset-y-0 left-0 z-50 flex w-[min(88vw,320px)] max-w-full flex-col overflow-x-hidden border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-2xl"
          >
            <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">{navHeader}</div>
              <button
                type="button"
                onClick={() => onLayoutChange({ navOpen: false })}
                aria-label="Close navigation"
                className="-mr-1.5 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{nav}</div>
            <ColumnFooter label="Module Nav Column footer bar">{navFooter}</ColumnFooter>
          </section>
        ) : null}

        {/* Right slide-over sub-actions sheet */}
        {showSubActions ? (
          <section
            data-slot={SHELL_SLOTS.moduleSubActions}
            data-column={SHELL_COLUMN_NAMES.moduleSubActions}
            role="dialog"
            aria-modal="true"
            aria-label={SHELL_COLUMN_NAMES.moduleSubActions}
            className="fixed inset-y-0 right-0 z-50 flex w-[min(94vw,420px)] max-w-full flex-col overflow-x-hidden border-l border-[var(--border-hairline)] bg-[var(--background)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-2xl"
          >
            <ColumnHeader label="Module Sub Actions Column top bar">{subActionsHeader}</ColumnHeader>
            <div className="flex min-h-0 flex-1 flex-col">{subActions}</div>
            <ColumnFooter label="Module Sub Actions Column footer bar">{subActionsFooter}</ColumnFooter>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-1 text-[var(--foreground)]">
      {/* 1 · Module Column — fixed 48px (hidden only during Focus Mode). */}
      {!hideModuleColumn ? (
        <section
          data-slot={SHELL_SLOTS.moduleColumn}
          data-column={SHELL_COLUMN_NAMES.moduleColumn}
          aria-label={SHELL_COLUMN_NAMES.moduleColumn}
          className="flex shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)]"
          style={{ width: MODULE_COLUMN_WIDTH }}
        >
          {/* Always rendered (h-10) so the Module Column top bar aligns with every other column. */}
          <ColumnHeader label="Module Column top bar" className="justify-center px-1.5">
            {moduleColumnHeader}
          </ColumnHeader>
          <div className="flex min-h-0 flex-1 flex-col">{moduleColumn}</div>
          {/* alwaysShow: the logo-only footer bar keeps the bottom seam unbroken;
              centered with tight padding so the 32px mark sits in the 48px column. */}
          <ColumnFooter label="Module Column footer bar" alwaysShow className="justify-center px-1.5">
            {moduleColumnFooter}
          </ColumnFooter>
        </section>
      ) : null}

      {/* 2 · Module Nav Column — Ctrl/Cmd+B, drag-resizable, shared unlocked width */}
      {showNav ? (
        <section
          data-slot={SHELL_SLOTS.moduleNav}
          data-column={SHELL_COLUMN_NAMES.moduleNav}
          aria-label={SHELL_COLUMN_NAMES.moduleNav}
          className="relative flex shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)]"
          style={{ width: layout.navWidth }}
        >
          {/* Always rendered (h-10): the nav top bar never disappears, even
              when the module supplies no navHeader content. */}
          <ColumnHeader label="Module Nav Column top bar">{navHeader}</ColumnHeader>
          <div className="flex min-h-0 flex-1 flex-col">{nav}</div>
          <ColumnFooter label="Module Nav Column footer bar">{navFooter}</ColumnFooter>
          <ColumnResizeHandle
            side="nav"
            width={layout.navWidth}
            min={NAV_MIN_WIDTH}
            max={NAV_MAX_WIDTH}
            ariaLabel="Resize Module Nav Column"
            onChange={(navWidth) => onLayoutChange({ navWidth })}
            locked={isNavLocked}
            onToggleLock={onToggleNavLock}
          />
        </section>
      ) : null}

      {/* 3 · Module Workspace Column — flexible main area (min 320px) */}
      <section
        data-slot={SHELL_SLOTS.moduleWorkspace}
        data-column={SHELL_COLUMN_NAMES.moduleWorkspace}
        aria-label={SHELL_COLUMN_NAMES.moduleWorkspace}
        className="flex min-w-[320px] flex-1 flex-col bg-[var(--background)]"
      >
        {/* Always rendered (h-10): the workspace header carries the active
            title (thread name in Chat) and hosts the PanelRight fallback
            toggle while the Sub Actions column is collapsed. */}
        <ColumnHeader label="Module Workspace Column top bar" className="px-0 py-0">
          {workspaceHeader}
        </ColumnHeader>
        <div className="flex min-h-0 flex-1 flex-col">{workspace}</div>
        <ColumnFooter label="Module Workspace Column footer bar">{workspaceFooter}</ColumnFooter>
      </section>

      {/* 4 · Module Sub Actions Column — Ctrl/Cmd+J, drag-resizable, shared unlocked width */}
      {showSubActions ? (
        <section
          data-slot={SHELL_SLOTS.moduleSubActions}
          data-column={SHELL_COLUMN_NAMES.moduleSubActions}
          aria-label={SHELL_COLUMN_NAMES.moduleSubActions}
          className="relative flex shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--background)]"
          style={{ width: layout.subActionsWidth }}
        >
          <ColumnResizeHandle
            side="sub-actions"
            width={layout.subActionsWidth}
            min={SUB_ACTIONS_MIN_WIDTH}
            max={SUB_ACTIONS_MAX_WIDTH}
            ariaLabel="Resize Module Sub Actions Column"
            onChange={(subActionsWidth) => onLayoutChange({ subActionsWidth })}
            locked={isSubActionsLocked}
            onToggleLock={onToggleSubActionsLock}
          />
          {/* Always rendered (h-10): the Sub Actions top bar never disappears,
              even when the module supplies no subActionsHeader content. */}
          <ColumnHeader label="Module Sub Actions Column top bar">{subActionsHeader}</ColumnHeader>
          <div className="flex min-h-0 flex-1 flex-col">{subActions}</div>
          <ColumnFooter label="Module Sub Actions Column footer bar">{subActionsFooter}</ColumnFooter>
        </section>
      ) : null}
    </div>
  );
}
