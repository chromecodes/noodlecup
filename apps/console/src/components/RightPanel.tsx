import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  Database,
  FlaskConical,
  Files,
  GitBranch,
  GitPullRequest,
  Globe,
  Info,
  Maximize2,
  MessagesSquare,
  Minimize2,
  PenTool,
  Plus,
  ScrollText,
  Search,
  Send,
  Terminal,
  X,
} from "lucide-react";
import type { GitStatus, ProfileDiscovery, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import type { BrainstormUpdateEvent, ThreadContext } from "../api.js";
import type { ThemeMode } from "../lib/prefs.js";
import type { ModuleContext, NoodlecupModule } from "../modules/types.js";
import { getModules } from "../modules/registry.js";
import { cn } from "../lib/cn.js";
import type { UiContextChip } from "../lib/uiContextChip.js";
import { getDesktopBridge } from "../lib/desktopBridge.js";
import {
  addPanelTab,
  clampPanelWidth,
  closePanelTab,
  filterRightPanelTabOptions,
  newTabId,
  updatePanelTab,
  type RightPanelState,
  type RightPanelTab,
  type RightPanelTabKind,
} from "../lib/rightPanelPrefs.js";
import { ApiTab } from "./panel/ApiTab.js";
import { BrowserTab, type BrowserOpenRequest } from "./panel/BrowserTab.js";
import { DbTab } from "./panel/DbTab.js";
import type { OpenFileInPanelHandler, OpenInAppHandler } from "./FileReferenceLink.js";
import { FilesTab, type FileOpenRequest } from "./panel/FilesTab.js";
import { GitDiffTab } from "./panel/GitDiffTab.js";
import { InfoTab } from "./panel/InfoTab.js";
import { LogsTab } from "./panel/LogsTab.js";
import { ModuleTab } from "./panel/ModuleTab.js";
import { ParallelChatTab } from "./panel/ParallelChatTab.js";
import { BrainstormTab } from "./panel/BrainstormTab.js";
import { SubagentsTab } from "./panel/SubagentsTab.js";
import { TerminalTab } from "./panel/TerminalTab.js";
import { TestsTab } from "./panel/TestsTab.js";
import { BlockErrorBoundary } from "./markdown/BlockErrorBoundary.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";

/** Everything the panel tabs need from the shell (no prop drilling through App). */
export interface RightPanelDeps {
  thread: ThreadRecord | null;
  project: ProjectRecord | null;
  profile: ProfileRecord | null;
  gitStatus: GitStatus | null;
  threadContext: ThreadContext | null;
  threads: ThreadRecord[];
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  gitStatuses: Record<string, GitStatus>;
  /** Bumped by the shell on WS `git_diff_changed` (auto-refreshes GitDiffTab). */
  gitDiffTick: number;
  /** Transient request to open a file directly in the Files tab File Manager. */
  fileOpenRequest?: FileOpenRequest | null;
  /** Transient request to navigate the Browser tab to a clicked thread link. */
  browserOpenRequest?: BrowserOpenRequest | null;
  /** Bumped by the shell on WS `brainstorm_updated` (auto-refreshes BrainstormTab). */
  brainstormTick: number;
  /** Last `brainstorm_updated` payload — BrainstormTab pulses on its own board. */
  lastBrainstormUpdate: BrainstormUpdateEvent | null;
  /** Shell theme mode — drives the Excalidraw canvas light/dark polarity. */
  theme: ThemeMode;
  /** Open the standalone Brainstorm module focused on one board ("Open Full Board"). */
  openBrainstormBoard?: (boardId: string) => void;
  ensureAllDiscovered: () => void;
  /** Shell creates a fresh thread and opens it in a new chat tab; resolves its id. */
  createParallelThread: () => Promise<string | null>;
  /** Currently active rail module — excluded from the Modules tab menu. */
  activeModuleId: string;
  onError: (message: string) => void;
  /** Browser recipes "Run in chat": insert text into the main composer. */
  onInsertComposerText: (text: string) => void;
  /** Promote a thread to the main workspace view (Subagents tab "Open full view"). */
  openThread?: (threadId: string) => void;
  /**
   * Open/focus the Right Panel `Subagents` tab with the given subagent thread
   * loaded in-panel (blueprint §7.5) — used by `ThreadSubagentsPanel` rows.
   */
  openSubagentInPanel?: (subagentId: string) => void;
  /** Open a file mention from Parallel Chat / Subagents inside the Files tab. */
  onOpenFileInPanel?: OpenFileInPanelHandler;
  /** Fallback IDE launcher for out-of-project file mentions inside panel tabs. */
  onOpenFileReference?: OpenInAppHandler;
  /** Opens `http(s)` / `//` links from Parallel Chat / Subagents inside the Browser tab. */
  onOpenUrl?: (url: string) => void;
  /**
   * Phase T9 D3: the Element Picker attaches a structured UI-context chip to
   * the composer draft (removable visual chip instead of raw text dump).
   */
  onAttachUiContextChip?: (chip: UiContextChip) => void;
}

const TAB_ICON: Record<RightPanelTabKind, typeof Info> = {
  info: Info,
  diff: GitPullRequest,
  terminal: Terminal,
  browser: Globe,
  chat: MessagesSquare,
  module: Info,
  subagents: GitBranch,
  brainstorm: PenTool,
  files: Files,
  logs: ScrollText,
  api: Send,
  db: Database,
  tests: FlaskConical,
};

const KIND_LABEL: Record<Exclude<RightPanelTabKind, "module">, string> = {
  info: "Info",
  diff: "Git Diff",
  terminal: "Terminal",
  browser: "Browser",
  chat: "Parallel Chat",
  subagents: "Subagents",
  brainstorm: "Brainstorm",
  files: "Files",
  logs: "Logs",
  api: "API",
  db: "DB",
  tests: "Tests",
};

/**
 * Docked resizable right panel (blueprint §4.1): left-edge drag handle
 * (320–760px, persisted on pointerup), compact scrollable tab bar with a
 * `+ New Tab` menu (built-in kinds + every registered rail module), and the
 * active tab rendered in `flex-1 min-h-0 overflow-hidden`. All tabs stay
 * mounted (inactive ones `hidden`) so terminal shells, browser frames, and
 * parallel chat sessions survive tab switches.
 */
export function RightPanel({
  state,
  onChange,
  moduleContext,
  deps,
  embedded = false,
}: {
  state: RightPanelState;
  onChange: (next: RightPanelState) => void;
  moduleContext: ModuleContext;
  deps: RightPanelDeps;
  /**
   * Embedded in the canonical Module Sub Actions Column: the shell owns the
   * column width + resize handle, so this panel fills its container and
   * skips its own drag handle. Per-thread tab memory (`rightPanelPrefs`)
   * and the BrowserTab ResizeObserver bounds sync are unchanged.
   */
  embedded?: boolean;
}) {
  // Live width during a drag; committed (and persisted) on pointerup.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);
  const width = dragWidth ?? state.width;

  useEffect(() => {
    if (!pickerOpen) {
      setPickerQuery("");
      return;
    }
    const raf = requestAnimationFrame(() => pickerInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [pickerOpen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const onHandlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragState.current = { startX: e.clientX, startWidth: state.width };
    setDragWidth(state.width);
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };
  const onHandlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragState.current;
    if (!drag) return;
    // Panel sits on the right: dragging left grows it.
    setDragWidth(clampPanelWidth(drag.startWidth + (drag.startX - e.clientX)));
  };
  const onHandlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragState.current;
    dragState.current = null;
    (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
    if (drag && dragWidth !== null && dragWidth !== state.width) {
      onChange({ ...state, width: dragWidth });
    }
    setDragWidth(null);
  };

  const addTab = useCallback(
    (kind: RightPanelTabKind, extra: Partial<RightPanelTab> = {}) => {
      const id = newTabId();
      const title =
        kind === "module" ? (extra.title ?? "Module") : KIND_LABEL[kind as Exclude<RightPanelTabKind, "module">];
      onChange(addPanelTab(state, { id, kind, title, ...extra }));
    },
    [state, onChange],
  );

  const closeTab = (tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (tab?.kind === "browser") {
      // Closing a Browser tab destroys its native WebContentsView (if any);
      // hidden views otherwise stay warm in the host LRU across thread switches.
      const viewId = `${deps.thread?.id ?? "global"}:${tab.id}`;
      void getDesktopBridge()?.browser.destroy(viewId).catch(() => {});
    }
    onChange(closePanelTab(state, tabId));
  };
  const activateTab = (tabId: string) => onChange({ ...state, activeTabId: tabId });

  const renderTab = (tab: RightPanelTab) => {
    switch (tab.kind) {
      case "info":
        return (
          <InfoTab
            thread={deps.thread}
            project={deps.project}
            profile={deps.profile}
            gitStatus={deps.gitStatus}
            context={deps.threadContext}
          />
        );
      case "diff":
        return (
          <GitDiffTab
            projectId={deps.project?.id ?? null}
            threadId={deps.thread?.id ?? null}
            profiles={deps.profiles}
            activeProfileId={deps.profile?.id ?? null}
            onInsertComposerText={deps.onInsertComposerText}
            onError={deps.onError}
            refreshTick={deps.gitDiffTick}
          />
        );
      case "terminal":
        return <TerminalTab projectId={deps.project?.id ?? null} threadId={deps.thread?.id ?? null} onError={deps.onError} />;
      case "browser":
        return (
          <BrowserTab
            viewId={`${deps.thread?.id ?? "global"}:${tab.id}`}
            active={tab.id === state.activeTabId}
            initialUrl={tab.url}
            openUrlRequest={deps.browserOpenRequest ?? null}
            onUrlChange={(url) => {
              if (tab.url !== url) onChange(updatePanelTab(state, tab.id, { url }));
            }}
            projectId={deps.project?.id ?? null}
            onInsertComposerText={deps.onInsertComposerText}
            {...(deps.onAttachUiContextChip ? { onAttachUiContextChip: deps.onAttachUiContextChip } : {})}
          />
        );
      // ---- Phase T9 D2: developer tabs ----
      case "files":
        return (
          <FilesTab
            projectId={deps.project?.id ?? null}
            openFileRequest={deps.fileOpenRequest ?? null}
            onInsertComposerText={deps.onInsertComposerText}
            onError={deps.onError}
          />
        );
      case "logs":
        return <LogsTab onError={deps.onError} />;
      case "api":
        return <ApiTab projectId={deps.project?.id ?? null} />;
      case "db":
        return <DbTab />;
      case "tests":
        return (
          <TestsTab
            projectId={deps.project?.id ?? null}
            onError={deps.onError}
          />
        );
      case "chat":
        return (
          <ParallelChatTab
            threadId={tab.threadId ?? null}
            threads={deps.threads}
            projects={deps.projects}
            profiles={deps.profiles}
            discoveries={deps.discoveries}
            discoverLoading={deps.discoverLoading}
            gitStatuses={deps.gitStatuses}
            onSelectThread={(threadId) => onChange(updatePanelTab(state, tab.id, { threadId }))}
            onCreateParallel={() => { void deps.createParallelThread(); }}
            onEnsureDiscovered={deps.ensureAllDiscovered}
            onError={deps.onError}
            {...(deps.onOpenFileInPanel ? { onOpenFileInPanel: deps.onOpenFileInPanel } : {})}
            {...(deps.onOpenFileReference ? { onOpenFileReference: deps.onOpenFileReference } : {})}
            {...(deps.openThread ? { onOpenThread: deps.openThread } : {})}
            {...(deps.onOpenUrl ? { onOpenUrl: deps.onOpenUrl } : {})}
          />
        );
      case "subagents":
        return (
          <SubagentsTab
            threadId={deps.thread?.id ?? null}
            threads={deps.threads}
            focusedThreadId={tab.threadId ?? null}
            onSelectThread={(threadId) => onChange(updatePanelTab(state, tab.id, { threadId: threadId ?? undefined }))}
            {...(deps.openThread ? { openThread: deps.openThread } : {})}
            projects={deps.projects}
            profiles={deps.profiles}
            discoveries={deps.discoveries}
            discoverLoading={deps.discoverLoading}
            gitStatuses={deps.gitStatuses}
            createParallelThread={deps.createParallelThread}
            ensureDiscovered={deps.ensureAllDiscovered}
            onError={deps.onError}
            {...(deps.onOpenFileInPanel ? { onOpenFileInPanel: deps.onOpenFileInPanel } : {})}
            {...(deps.onOpenFileReference ? { onOpenFileReference: deps.onOpenFileReference } : {})}
            {...(deps.onOpenUrl ? { onOpenUrl: deps.onOpenUrl } : {})}
          />
        );
      case "brainstorm":
        return (
          <BrainstormTab
            threadId={deps.thread?.id ?? null}
            threadTitle={deps.thread?.title ?? null}
            projectId={deps.project?.id ?? null}
            projectName={deps.project?.name ?? null}
            theme={deps.theme}
            refreshTick={deps.brainstormTick}
            lastUpdate={deps.lastBrainstormUpdate}
            {...(deps.openBrainstormBoard ? { onOpenFullBoard: deps.openBrainstormBoard } : {})}
            onSendToComposer={deps.onInsertComposerText}
            onError={deps.onError}
          />
        );
      case "module":
        return tab.moduleId ? <ModuleTab moduleId={tab.moduleId} moduleContext={moduleContext} /> : null;
      default:
        return null;
    }
  };

  // Module tabs: every registered module except the main-pane chat surface
  // (Parallel Chat tabs cover side-by-side threads) and the currently active
  // rail module (that view already fills the main pane).
  const moduleTabs = getModules().filter((m) => m.id !== "chat" && m.id !== deps.activeModuleId);
  const groupedPickerOptions = filterRightPanelTabOptions(
    pickerQuery,
    moduleTabs.map((mod) => ({
      moduleId: mod.id,
      label: mod.label,
      description: mod.description,
    })),
  );
  const openTabKinds = new Set(state.tabs.map((t) => (t.kind === "module" ? `module:${t.moduleId}` : t.kind)));

  return (
    <div
      className={cn(
        "relative flex h-full min-w-0 flex-1 flex-col bg-[var(--background)]",
        fullscreen && "fixed inset-0 z-50 border-l border-[var(--border-hairline)] shadow-2xl",
      )}
      style={embedded || fullscreen ? undefined : { width }}
    >
      {/* Drag-resize handle (left edge) — shell owns resizing when embedded */}
      {embedded || fullscreen ? null : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right panel"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerUp}
          onPointerCancel={onHandlePointerUp}
          className="absolute inset-y-0 left-0 z-10 w-1 cursor-col-resize transition hover:bg-[var(--state-active)]"
        />
      )}

      {/* Tab bar (inside the shell's h-10 top-bar seam — never a drag surface) */}
      <div className="nc-no-drag flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--border-hairline)] px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {state.tabs.map((tab) => {
            const Icon = tab.kind === "module" && tab.moduleId ? (getModules().find((m) => m.id === tab.moduleId)?.icon ?? TAB_ICON.module) : TAB_ICON[tab.kind];
            const active = tab.id === state.activeTabId;
            return (
              <div
                key={tab.id}
                className={cn(
                  "group flex h-7 max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition",
                  active
                    ? "bg-[var(--state-active)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                )}
                onClick={() => activateTab(tab.id)}
                title={tab.title}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span className="min-w-0 truncate">{tab.title}</span>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}
                  className="ml-0.5 shrink-0 rounded p-0.5 opacity-0 transition hover:bg-[var(--state-hover)] group-hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Fullscreen toggle */}
        <button
          type="button"
          onClick={() => setFullscreen((v) => !v)}
          aria-pressed={fullscreen}
          aria-label={fullscreen ? "Exit fullscreen panel" : "Expand panel fullscreen"}
          title={fullscreen ? "Exit fullscreen (Esc)" : "Fullscreen panel"}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>

        {/* Searchable, grouped New Tab picker */}
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            aria-label="New panel tab"
            title="New tab"
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="end"
            className="flex w-[340px] max-h-[min(70vh,28rem)] flex-col overflow-hidden p-0"
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
              <input
                ref={pickerInputRef}
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setPickerOpen(false);
                  }
                }}
                placeholder="Search tabs & modules…"
                aria-label="Search right panel tabs"
                className="min-w-0 flex-1 border-0 bg-transparent text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {groupedPickerOptions.length === 0 ? (
                <div className="px-2.5 py-6 text-center text-xs text-[var(--subtle-foreground)]">
                  No tabs match “{pickerQuery.trim()}”.
                </div>
              ) : (
                groupedPickerOptions.map((group, groupIdx) => (
                  <div key={group.id} className={cn(groupIdx > 0 && "mt-2 border-t border-[var(--border-hairline)] pt-2")}>
                    <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                      {group.label}
                    </div>
                    <div className="space-y-0.5">
                      {group.options.map((opt) => {
                        const mod =
                          opt.kind === "module" && opt.moduleId
                            ? moduleTabs.find((m) => m.id === opt.moduleId)
                            : undefined;
                        const Icon = mod?.icon ?? TAB_ICON[opt.kind];
                        const openKey = opt.kind === "module" ? `module:${opt.moduleId}` : opt.kind;
                        const isOpen = openTabKinds.has(openKey);
                        return (
                          <button
                            key={openKey}
                            type="button"
                            onClick={() => {
                              if (opt.kind === "module" && opt.moduleId) {
                                addTab("module", { moduleId: opt.moduleId, title: opt.label });
                              } else {
                                addTab(opt.kind);
                              }
                              setPickerOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition hover:bg-[var(--state-hover)] focus-visible:bg-[var(--state-hover)] focus-visible:outline-none"
                          >
                            <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-[var(--foreground)]">{opt.label}</span>
                                {isOpen ? (
                                  <span className="shrink-0 rounded-full bg-[var(--state-active)] px-1.5 py-0.25 text-[9.5px] font-medium text-[var(--muted-foreground)]">
                                    Open
                                  </span>
                                ) : null}
                              </div>
                              <p className="truncate text-[10.5px] text-[var(--subtle-foreground)]">{opt.description}</p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {/* Tab bodies: all mounted, inactive ones hidden (terminals/frames stay warm) */}
      <div className="flex min-h-0 flex-1 flex-col">
        {state.tabs.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
            No tabs open — press <span className="mx-1 font-mono">+</span> to add one.
          </div>
        ) : (
          state.tabs.map((tab) => (
            <div key={tab.id} className={cn("min-h-0 flex-1 overflow-hidden", tab.id !== state.activeTabId && "hidden")}>
              <BlockErrorBoundary label={`Could not render ${tab.title}`}>
                {renderTab(tab)}
              </BlockErrorBoundary>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * Universal Module Sub Actions Column fallback (used by every module that
 * does not supply its own `renderSubActions` slot — Chat keeps the rich
 * `RightPanel` tabs above). The inherited tab shows the active module's own
 * info/metadata; the `+` switcher opens any other registered module right
 * inside this column via the same `ModuleTab` seam the Chat panel uses.
 */
export function UniversalSubActions({
  module: activeModule,
  moduleContext,
}: {
  module: NoodlecupModule;
  moduleContext: ModuleContext;
}) {
  const [openModuleId, setOpenModuleId] = useState<string | null>(null);

  // Same exclusions as the Chat panel's module menu: Chat (Parallel Chat
  // tabs cover threads side-by-side) and the active module (already primary).
  const switchableModules = getModules().filter((m) => m.id !== "chat" && m.id !== activeModule.id);
  const openModule = openModuleId ? getModules().find((m) => m.id === openModuleId) : undefined;
  const ActiveIcon = activeModule.icon;
  const activeThread = moduleContext.activeThreadId
    ? moduleContext.threads.find((t) => t.id === moduleContext.activeThreadId)
    : undefined;

  const metadata: Array<{ label: string; value: string }> = [
    { label: "Projects", value: String(moduleContext.projects.length) },
    { label: "Provider profiles", value: String(moduleContext.profiles.length) },
    { label: "Threads", value: String(moduleContext.threads.length) },
    ...(activeThread ? [{ label: "Active thread", value: activeThread.title }] : []),
  ];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[var(--background)]">
      {/* Inherited tab + opened-module tab + `+` switcher */}
      <div className="nc-no-drag flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--border-hairline)] px-1.5">
        <div
          className={cn(
            "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition",
            openModuleId === null
              ? "bg-[var(--state-active)] text-[var(--foreground)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
          )}
          onClick={() => setOpenModuleId(null)}
          title={activeModule.label}
        >
          <ActiveIcon className="h-3 w-3 shrink-0" />
          <span className="max-w-[160px] truncate">{activeModule.label}</span>
        </div>

        {openModule ? (
          <div className="group flex h-7 max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--state-active)] px-2 text-xs text-[var(--foreground)] transition">
            <openModule.icon className="h-3 w-3 shrink-0" />
            <span className="min-w-0 truncate">{openModule.label}</span>
            <button
              type="button"
              aria-label={`Close ${openModule.label}`}
              onClick={(e) => {
                e.stopPropagation();
                setOpenModuleId(null);
              }}
              className="ml-0.5 shrink-0 rounded p-0.5 opacity-0 transition hover:bg-[var(--state-hover)] group-hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : null}

        <div className="flex-1" aria-hidden />

        <Menu>
          <MenuTrigger
            aria-label="Open module in Sub Actions column"
            title="Open module here"
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </MenuTrigger>
          <MenuContent side="bottom" align="end" className="min-w-[180px]">
            <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
              Open in Sub Actions
            </div>
            {switchableModules.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11px] text-[var(--subtle-foreground)]">No other modules available.</div>
            ) : (
              switchableModules.map((mod) => (
                <MenuItem key={mod.id} onClick={() => setOpenModuleId(mod.id)}>
                  <mod.icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                  <span>{mod.label}</span>
                </MenuItem>
              ))
            )}
          </MenuContent>
        </Menu>
      </div>

      {/* Body: inherited module info, or the switched-in module via ModuleTab */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {openModuleId ? (
          <ModuleTab moduleId={openModuleId} moduleContext={moduleContext} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--state-hover)] text-[var(--foreground)]">
                <ActiveIcon className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--foreground)]">{activeModule.label}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{activeModule.description}</p>
              </div>
            </div>
            <dl className="space-y-2">
              {metadata.map((row) => (
                <div key={row.label} className="flex items-baseline justify-between gap-3 text-xs">
                  <dt className="shrink-0 text-[var(--subtle-foreground)]">{row.label}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-[var(--foreground)]" title={row.value}>
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
              Press <span className="font-mono">+</span> to open any module here, side-by-side with {activeModule.label}.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
