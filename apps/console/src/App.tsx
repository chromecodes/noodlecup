import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, PanelLeft, PanelRight, SlidersHorizontal, X } from "lucide-react";
import type { GitStatus, OpenInAppInput, PatchThreadInput, ThreadRecord, ThreadStatus } from "@noodlecup/domain";
import { api, ApiError, isMissingEndpoint, setUnauthorizedHandler } from "./api.js";
import { ActivityRail, ModuleColumnLogoButton } from "./components/ActivityRail.js";
import { BrandMark } from "./components/BrandMark.js";
import { CommandPalette, type CommandPaletteAction } from "./components/CommandPalette.js";
import { Composer } from "./components/Composer.js";
import { ComposerStatusBar } from "./components/ComposerStatusBar.js";
import { CustomizeRailDialog } from "./components/CustomizeRailDialog.js";
import { ContextMeter } from "./components/ContextMeter.js";
import { FolderBrowserDialog } from "./components/FolderBrowserDialog.js";
import { GitBranchSelector } from "./components/GitBranchSelector.js";
import { ManageProjectsDialog } from "./components/ManageProjectsDialog.js";
import { MessageQueueBar } from "./components/MessageQueueBar.js";
import { NewThreadView, type NewThreadDraft } from "./components/NewThreadView.js";
import { RightPanel, UniversalSubActions, type RightPanelDeps } from "./components/RightPanel.js";
import type { FileLinkContext } from "./components/FileReferenceLink.js";
import { FileIconThemeProvider } from "./components/FileIconThemeProvider.js";
import type { BrowserOpenRequest } from "./components/panel/BrowserTab.js";
import type { FileOpenRequest } from "./components/panel/FilesTab.js";
import { FourColumnShell } from "./components/shell/FourColumnShell.js";
import { BlockErrorBoundary } from "./components/markdown/BlockErrorBoundary.js";
import { Sidebar } from "./components/Sidebar.js";
import { ThreadSubagentsPanel } from "./components/ThreadSubagentsPanel.js";
import { Timeline } from "./components/Timeline.js";
import type { ThreadSubagentsResponse } from "./lib/subagents.js";
import { WorkspaceTopBar } from "./components/WorkspaceTopBar.js";
import { Button } from "./components/ui/button.js";
import { formatMessageWithAttachments, type DraftAttachment } from "./lib/attachments.js";
import { resolveInAppBrowserUrl } from "./lib/browserUrl.js";
import { getDesktopBridge } from "./lib/desktopBridge.js";
import { buildOpenInPayload, type FileReference } from "./lib/fileLinks.js";
import { formatUiContextPrompt, type AttachedUiContextChip } from "./lib/uiContextChip.js";
import { clearDraft, loadDraft, saveDraft } from "./lib/draftStore.js";
import { triggerDownload } from "./lib/exportData.js";
import { deriveThreadTitle } from "./lib/format.js";
import { dequeue, editQueueItem, enqueue, reorderQueueItem, shiftNext, type QueuedItem } from "./lib/messageQueue.js";
import {
  extractThreadIdFromPath,
  normalizePairPath,
  sanitizeInternalNavUrl,
  shouldUseMobileShell,
} from "./lib/mobile.js";
import {
  requestNotificationPermission,
  showAgentNotification,
} from "./lib/notifications.js";
import { evaluateThreadTransitions, shouldMarkReadOnSelect } from "./lib/threadReadState.js";
import { applyThemeToElement, readThemePref, writeThemePref, type ThemeMode } from "./lib/prefs.js";
import {
  applyFocusModeToElement,
  effectiveFocusLayout,
  readFocusModePref,
  writeFocusModePref,
  type FocusModePrefs,
} from "./lib/focusMode.js";
import { readSelectedProjectPref, writeSelectedProjectPref } from "./lib/projects.js";
import {
  addPanelTab,
  deletePerThreadRightPanelState,
  newTabId,
  readPerThreadRightPanelStates,
  readRightPanelState,
  resolveThreadPanelState,
  writePerThreadRightPanelState,
  writeRightPanelState,
  type PerThreadRightPanelStates,
  type RightPanelState,
  type RightPanelTabKind,
} from "./lib/rightPanelPrefs.js";
import { foldTimeline, type TimelineItem } from "./lib/timeline.js";
import {
  exportFileName,
  exportMimeType,
  timelineToJson,
  timelineToMarkdown,
  type ThreadExportFormat,
} from "./lib/threadExport.js";
import {
  defaultRailPrefs,
  normalizeRailPrefs,
  orderModules,
  readRailPrefs,
  recordActiveModule,
  resolveStartupModule,
  subscribeRailPrefs,
  writeRailPrefs,
  type RailPrefs,
} from "./lib/railPrefs.js";
import {
  getModuleShellLayout,
  readShellLayoutPrefs,
  setNavLocked,
  setSubActionsLocked,
  updateModuleShellLayout,
  writeShellLayoutPrefs,
  type ModuleShellLayout,
  type ShellLayoutPrefs,
} from "./lib/shellLayoutPrefs.js";
import { builtinModules, getModule } from "./modules/registry.js";
import { parseModelPreference } from "./lib/threadSettings.js";
import type { ModuleContext } from "./modules/types.js";
import { useWorkspace } from "./state/useWorkspace.js";

const initialDraft = (): NewThreadDraft => ({
  projectId: null,
  branchName: null,
  permissionMode: "prompt",
  profileId: "",
  model: "",
  effort: null,
});

export function App() {
  const redirectToPair = useCallback(() => {
    if (typeof window === "undefined") return;
    if (!normalizePairPath(window.location.pathname)) {
      window.location.assign("/pair");
    }
  }, []);
  const ws = useWorkspace({ onUnauthorized: redirectToPair });

  // Unified responsive mode (`< 768px` or `?view=mobile`; `?view=desktop` forces desktop).
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 1280 : window.innerWidth,
  );
  const [locationSearch, setLocationSearch] = useState(() =>
    typeof window === "undefined" ? "" : window.location.search,
  );
  const isMobile = shouldUseMobileShell(viewportWidth, locationSearch);
  const [mobileNavOpen, setMobileNavOpen] = useState(() =>
    typeof window !== "undefined" && !extractThreadIdFromPath(window.location.pathname),
  );
  const [mobileSubOpen, setMobileSubOpen] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => redirectToPair());
    return () => setUnauthorizedHandler(null);
  }, [redirectToPair]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    const onPopState = () => {
      setLocationSearch(window.location.search);
      const deepThreadId = extractThreadIdFromPath(window.location.pathname);
      if (deepThreadId) {
        ws.setActiveThreadId(deepThreadId);
        setMobileNavOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("popstate", onPopState);
    };
  }, [ws.setActiveThreadId]);

  // Apply initial `/threads/:id` deep-link once threads load (e.g. push notification click).
  const appliedInitialPathRef = useRef(false);
  useEffect(() => {
    if (appliedInitialPathRef.current || typeof window === "undefined") return;
    const deepThreadId = extractThreadIdFromPath(window.location.pathname);
    if (!deepThreadId) {
      appliedInitialPathRef.current = true;
      return;
    }
    if (ws.threads.some((t) => t.id === deepThreadId)) {
      appliedInitialPathRef.current = true;
      ws.setActiveThreadId(deepThreadId);
      setMobileNavOpen(false);
    }
  }, [ws.threads, ws.setActiveThreadId]);

  // Service worker `nc_navigate` handler (tapping a Web Push notification opens that thread in the real App).
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onSwMessage = (ev: MessageEvent) => {
      const data = ev.data as { type?: unknown; url?: unknown } | null;
      if (!data || data.type !== "nc_navigate" || typeof data.url !== "string") return;
      const safe = sanitizeInternalNavUrl(data.url);
      if (!safe) return;
      const parsed = new URL(safe, window.location.origin);
      const threadId = extractThreadIdFromPath(parsed.pathname);
      if (threadId) {
        const currentView = new URLSearchParams(window.location.search).get("view");
        if (currentView && !parsed.searchParams.has("view")) parsed.searchParams.set("view", currentView);
        window.history.pushState(null, "", `${parsed.pathname}${parsed.search}`);
        setLocationSearch(parsed.search);
        ws.setActiveThreadId(threadId);
        setSelectedModuleId("chat");
        setComposingNew(false);
        setMobileNavOpen(false);
      } else {
        window.history.pushState(null, "", safe);
        setLocationSearch(parsed.search);
      }
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onSwMessage);
  }, [ws.setActiveThreadId]);
  // Latest workspace values for stable file-link callbacks (no stale closure
  // when a link is clicked after threads/projects refresh or the thread changes).
  const fileLinkWorkspaceRef = useRef({
    threads: ws.threads,
    activeThread: ws.activeThread,
    activeThreadId: ws.activeThreadId,
    activeProject: ws.activeProject,
    setError: ws.setError,
  });
  fileLinkWorkspaceRef.current = {
    threads: ws.threads,
    activeThread: ws.activeThread,
    activeThreadId: ws.activeThreadId,
    activeProject: ws.activeProject,
    setError: ws.setError,
  };
  const [theme, setTheme] = useState<ThemeMode>(readThemePref);
  const [focusMode, setFocusMode] = useState<FocusModePrefs>(readFocusModePref);
  // Canonical 4-column shell layout, persisted per module (`noodlecup:shell-layout`).
  const [shellPrefs, setShellPrefs] = useState<ShellLayoutPrefs>(() => readShellLayoutPrefs());
  const [railPrefs, setRailPrefs] = useState<RailPrefs>(() => readRailPrefs(builtinModules));
  const [threadSubagents, setThreadSubagents] = useState<ThreadSubagentsResponse>({ parent: null, subagents: [] });

  useEffect(() => {
    const id = ws.activeThreadId;
    if (!id) {
      setThreadSubagents({ parent: null, subagents: [] });
      return;
    }
    let cancelled = false;
    void api
      .threadSubagents(id)
      .then((res) => {
        if (!cancelled) setThreadSubagents(res);
      })
      .catch(() => {
        if (!cancelled) setThreadSubagents({ parent: null, subagents: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [ws.activeThreadId, ws.threads.length]);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  /** Explicitly chosen module; `null` means "resolve from startup prefs". */
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [gitStatuses, setGitStatuses] = useState<Record<string, GitStatus>>({});
  const [browseOpen, setBrowseOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  // Phase T9 D3: structured UI-context chips (Element Picker) attached to the
  // composer draft — removable visual chips, serialized into the message on send.
  const [uiChips, setUiChips] = useState<AttachedUiContextChip[]>([]);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  // Queue/steer-while-streaming (blueprint §4.2.2) + Ctrl+K palette + focus.
  const [queue, setQueue] = useState<QueuedItem[]>([]);
  const [commandOpen, setCommandOpen] = useState(false);
  const [focusToken, setFocusToken] = useState(0);
  const [searchRequestToken, setSearchRequestToken] = useState(0);
  /** Transient request that opens a clicked chat file link directly in the Files tab. */
  const [fileOpenRequest, setFileOpenRequest] = useState<FileOpenRequest | null>(null);
  const fileOpenTokenRef = useRef(0);
  /** Transient request that opens a clicked web link inside the Browser tab. */
  const [browserOpenRequest, setBrowserOpenRequest] = useState<BrowserOpenRequest | null>(null);
  const browserOpenTokenRef = useRef(0);
  // Dual-surface Brainstorm (blueprint §6): the board the shell wants the
  // standalone module to focus — set by the thread panel's "Open Full Board".
  const [brainstormFocusBoardId, setBrainstormFocusBoardId] = useState<string | null>(null);

  // --- Per-thread composer draft persistence (blueprint §4.2.1) ---
  // Restore on thread switch, debounced save on change, clear on send. The
  // dirty flag stops the save effect from re-writing the previous thread's
  // text under the new thread's key in the same commit as a switch.
  const composerDirtyRef = useRef(false);
  const draftThreadRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (draftThreadRef.current === ws.activeThreadId) return;
    draftThreadRef.current = ws.activeThreadId;
    composerDirtyRef.current = false;
    setQueue([]); // the queue belonged to the previous thread
    const key = ws.activeThreadId;
    const saved = key !== null ? loadDraft(key) : null;
    setComposer(saved?.text ?? "");
  }, [ws.activeThreadId]);

  useEffect(() => {
    const key = ws.activeThreadId;
    if (!key || !composerDirtyRef.current) return;
    const timer = setTimeout(() => {
      saveDraft(key, composer);
    }, 350);
    return () => clearTimeout(timer);
  }, [composer, ws.activeThreadId]);

  const handleComposerChange = useCallback((next: string) => {
    composerDirtyRef.current = true;
    setComposer(next);
  }, []);

  // Fresh new-thread start page: draft configuration only exists in memory —
  // no thread row is created until the user hits Send.
  const [composingNew, setComposingNew] = useState(false);
  const [draft, setDraft] = useState<NewThreadDraft>(initialDraft);

  // Docked right panel (blueprint + per-thread persistence): the GLOBAL record
  // (`noodlecup:right-panel`) keeps the shared layout defaults (`open` +
  // `width`); every thread preserves its own tabs/activeTabId under
  // `noodlecup:right-panel:threads`. Switching threads immediately swaps the
  // panel contents (RightPanel is keyed by threadId), and returning to an
  // earlier thread restores exactly that thread's layout. A thread opened for
  // the first time gets a sensible default layout (Info + Browser).
  const [globalPanel, setGlobalPanel] = useState<RightPanelState>(() => readRightPanelState());
  const [perThreadPanels, setPerThreadPanels] = useState<PerThreadRightPanelStates>(() => readPerThreadRightPanelStates());
  const [rightPanel, setRightPanel] = useState<RightPanelState>(() =>
    resolveThreadPanelState(null, globalPanel, perThreadPanels),
  );
  const globalPanelRef = useRef(globalPanel);
  globalPanelRef.current = globalPanel;
  const perThreadPanelsRef = useRef(perThreadPanels);
  perThreadPanelsRef.current = perThreadPanels;
  const rightPanelRef = useRef(rightPanel);
  rightPanelRef.current = rightPanel;
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = ws.activeThreadId;

  /** Persist + render one panel state: open/width are global, tabs per-thread. */
  const applyRightPanel = useCallback((next: RightPanelState) => {
    setRightPanel(next);
    const threadId = activeThreadIdRef.current;
    setGlobalPanel((cur) => {
      const globalNext = threadId === null ? next : { ...cur, open: next.open, width: next.width };
      writeRightPanelState(globalNext);
      return globalNext;
    });
    if (threadId !== null) {
      const entry = { tabs: next.tabs, activeTabId: next.activeTabId };
      setPerThreadPanels((cur) => ({ ...cur, [threadId]: entry }));
      writePerThreadRightPanelState(threadId, entry);
    }
  }, []);

  const updateRightPanel = useCallback((next: RightPanelState) => applyRightPanel(next), [applyRightPanel]);
  const toggleRightPanel = useCallback(() => {
    const cur = rightPanelRef.current;
    applyRightPanel({ ...cur, open: !cur.open });
  }, [applyRightPanel]);

  /**
   * Open a subagent thread inside the Right Panel `Subagents` tab (blueprint
   * §7.5): ensures the panel is open, creates/activates the tab, and records
   * the focused thread id on it. The main workspace stays on the parent.
   */
  const openSubagentInPanel = useCallback((subagentId: string) => {
    const cur = rightPanelRef.current;
    const existing = cur.tabs.find((t) => t.kind === "subagents");
    const tabs = existing
      ? cur.tabs.map((t) => (t.id === existing.id ? { ...t, threadId: subagentId } : t))
      : [...cur.tabs, { id: newTabId(), kind: "subagents" as const, title: "Subagents", threadId: subagentId }];
    const activeTabId = existing ? existing.id : tabs[tabs.length - 1]?.id ?? null;
    applyRightPanel({ ...cur, open: true, tabs, activeTabId });
  }, [applyRightPanel]);

  /**
   * Open an `http(s)` / `//` link clicked inside the thread workspace in the
   * Right Panel in-app Browser tab (reusing an existing browser tab when present).
   */
  const handleOpenUrlInBrowser = useCallback((rawUrl: string) => {
    const url = resolveInAppBrowserUrl(rawUrl);
    if (!url) return;
    const cur = rightPanelRef.current;
    const existing = cur.tabs.find((t) => t.kind === "browser");
    const tabs = existing
      ? cur.tabs.map((t) => (t.id === existing.id ? { ...t, url } : t))
      : [...cur.tabs, { id: newTabId(), kind: "browser" as const, title: "Browser", url }];
    const activeTabId = existing ? existing.id : tabs[tabs.length - 1]?.id ?? null;
    browserOpenTokenRef.current += 1;
    setBrowserOpenRequest({ url, nonce: browserOpenTokenRef.current });
    applyRightPanel({ ...cur, open: true, tabs, activeTabId });
  }, [applyRightPanel]);

  // Thread switch: immediately resolve that thread's preserved panel layout
  // (or the default on first open). The <RightPanel key={threadId}> remount
  // swaps all tab contents with it.
  useEffect(() => {
    // A pending file-open / browser-open request belongs to the previous
    // thread's panel; drop both so newly keyed tabs never replay stale opens.
    setFileOpenRequest(null);
    setBrowserOpenRequest(null);
    setRightPanel(resolveThreadPanelState(ws.activeThreadId, globalPanelRef.current, perThreadPanelsRef.current));
  }, [ws.activeThreadId]);

  // Live Settings → rail sync: any writeRailPrefs (settings sections, the
  // customize dialog) fires `noodlecup:rail-prefs-changed`; apply showBadges /
  // startupModule changes immediately — no reload.
  useEffect(() => subscribeRailPrefs((prefs) => setRailPrefs(prefs)), []);

  useEffect(() => {
    applyThemeToElement(document.documentElement, theme);
    writeThemePref(theme);
  }, [theme]);

  useEffect(() => {
    applyFocusModeToElement(document.documentElement, focusMode);
    writeFocusModePref(focusMode);
  }, [focusMode]);

  // Fall back to "No project" when the drafted project no longer exists.
  useEffect(() => {
    if (draft.projectId !== null && ws.projects.length > 0 && !ws.projects.some((p) => p.id === draft.projectId)) {
      setDraft((cur) => ({ ...cur, projectId: null, branchName: null }));
      writeSelectedProjectPref(null);
    }
  }, [ws.projects, draft.projectId]);

  const toggleTheme = () => setTheme((m) => (m === "dark" ? "light" : "dark"));

  // --- Activity rail / module shell ---
  const normalizedPrefs = normalizeRailPrefs(railPrefs, builtinModules);
  const orderedModules = orderModules(normalizedPrefs, builtinModules);
  const hiddenIdSet = new Set(normalizedPrefs.hidden);
  const visibleModules = orderedModules.filter((m) => !hiddenIdSet.has(m.id));
  const hiddenModules = orderedModules.filter((m) => hiddenIdSet.has(m.id));

  const startupModuleId = resolveStartupModule(normalizedPrefs, {
    hasActiveThread: ws.activeThreadId !== null,
    activeThreadId: ws.activeThreadId,
  });
  const activeModule =
    getModule(selectedModuleId ?? startupModuleId) ?? getModule("chat") ?? builtinModules[0] ?? null;
  const activeModuleId = activeModule?.id ?? "chat";

  const handleGitStatusChange = useCallback((projectId: string, status: GitStatus) => {
    setGitStatuses((cur) => (cur[projectId] === status ? cur : { ...cur, [projectId]: status }));
  }, []);

  const updateRailPrefs = (next: RailPrefs) => {
    setRailPrefs(next);
    writeRailPrefs(next);
  };

  const selectModule = (id: string) => {
    setSelectedModuleId(id);
    if (isMobile) {
      setMobileSubOpen(false);
      setMobileNavOpen(id === "settings");
    }
    setRailPrefs((cur) => {
      const next = recordActiveModule(cur, id, builtinModules);
      writeRailPrefs(next);
      return next;
    });
  };

  // --- Canonical 4-column shell layout (per module) ---
  const storedLayout = getModuleShellLayout(shellPrefs, activeModuleId);
  // Chat's Sub Actions open state stays synced with the right-panel state so
  // per-thread tab memory (`rightPanelPrefs`) keeps working untouched, while
  // width (shared or individually locked for Chat) comes from `shellPrefs`.
  const desktopLayout: ModuleShellLayout =
    activeModuleId === "chat"
      ? { ...storedLayout, subActionsOpen: rightPanel.open }
      : storedLayout;
  const activeLayout: ModuleShellLayout = isMobile
    ? { ...desktopLayout, navOpen: mobileNavOpen, subActionsOpen: mobileSubOpen }
    : desktopLayout;

  const updateShellLayout = useCallback((moduleId: string, patch: Partial<ModuleShellLayout>) => {
    setShellPrefs((cur) => {
      const next = updateModuleShellLayout(cur, moduleId, patch);
      writeShellLayoutPrefs(next);
      return next;
    });
  }, []);

  /** Lock/unlock the Module Nav Column resize border for the active module. */
  const toggleNavLock = useCallback(() => {
    setShellPrefs((cur) => {
      const current = getModuleShellLayout(cur, activeModuleId);
      const next = setNavLocked(cur, activeModuleId, !current.navLocked);
      writeShellLayoutPrefs(next);
      return next;
    });
  }, [activeModuleId]);

  /** Lock/unlock the Module Sub Actions Column resize border for the active module. */
  const toggleSubActionsLock = useCallback(() => {
    setShellPrefs((cur) => {
      const current = getModuleShellLayout(cur, activeModuleId);
      const next = setSubActionsLocked(cur, activeModuleId, !current.subActionsLocked);
      writeShellLayoutPrefs(next);
      return next;
    });
  }, [activeModuleId]);

  const handleShellLayoutChange = useCallback(
    (patch: Partial<ModuleShellLayout>) => {
      if (isMobile) {
        if (patch.navOpen !== undefined) setMobileNavOpen(patch.navOpen);
        if (patch.subActionsOpen !== undefined) setMobileSubOpen(patch.subActionsOpen);
        return;
      }
      updateShellLayout(activeModuleId, patch);
      if (
        activeModuleId === "chat" &&
        (patch.subActionsOpen !== undefined ||
          (patch.subActionsWidth !== undefined && !activeLayout.subActionsLocked))
      ) {
        const cur = rightPanelRef.current;
        applyRightPanel({
          ...cur,
          open: patch.subActionsOpen ?? cur.open,
          width:
            patch.subActionsWidth !== undefined && !activeLayout.subActionsLocked
              ? patch.subActionsWidth
              : cur.width,
        });
      }
    },
    [activeLayout.subActionsLocked, activeModuleId, applyRightPanel, isMobile, updateShellLayout],
  );

  // Sync Chat shell open state into prefs whenever the right panel changes
  // elsewhere (WorkspaceTopBar toggle, parallel-tab creation, Ctrl/Cmd+J).
  // Width is owned by FourColumnShell (`shellPrefs`), never overwritten from
  // `rightPanel.width`.
  useEffect(() => {
    if (activeModuleId !== "chat") return;
    setShellPrefs((cur) => {
      const stored = getModuleShellLayout(cur, "chat");
      if (stored.subActionsOpen === rightPanel.open) return cur;
      const next = updateModuleShellLayout(cur, "chat", { subActionsOpen: rightPanel.open });
      writeShellLayoutPrefs(next);
      return next;
    });
  }, [activeModuleId, rightPanel.open]);

  const hasModuleNav = !!activeModule?.hasThreadSidebar || !!activeModule?.renderNav;

  /** Ctrl/Cmd+B: toggle the Module Nav Column for the active module. */
  const handleToggleSidebar = () => {
    if (isMobile) {
      if (!hasModuleNav) {
        selectModule("chat");
        setMobileNavOpen(true);
        return;
      }
      setMobileNavOpen((open) => !open);
      return;
    }
    if (!hasModuleNav) {
      // No Module Nav Column on this module: jump to Chat and open it there.
      selectModule("chat");
      updateShellLayout("chat", { navOpen: true });
      return;
    }
    updateShellLayout(activeModuleId, { navOpen: !activeLayout.navOpen });
  };

  /** Ctrl/Cmd+J: toggle the Module Sub Actions Column (Chat keeps right-panel state). */
  const toggleSubActionsColumn = useCallback(() => {
    if (isMobile) {
      setMobileSubOpen((open) => !open);
      return;
    }
    if (activeModuleId === "chat") {
      toggleRightPanel();
      return;
    }
    updateShellLayout(activeModuleId, { subActionsOpen: !activeLayout.subActionsOpen });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModuleId, activeLayout.subActionsOpen, isMobile, toggleRightPanel, updateShellLayout]);

  /** Settings is a shell module, never a separate page. */
  const openSettings = () => selectModule("settings");

  // Live git status (branch, dirty state, ahead/behind, worktree) for the active thread's project.
  const activeProjectId = ws.activeThread?.projectId ?? null;
  useEffect(() => {
    if (!activeProjectId) {
      setGitStatus(null);
      setGitLoading(false);
      return;
    }
    let cancelled = false;
    setGitLoading(true);
    api
      .projectGitStatus(activeProjectId)
      .then((status) => { if (!cancelled) setGitStatus(status); })
      .catch(() => { if (!cancelled) setGitStatus(null); })
      .finally(() => { if (!cancelled) setGitLoading(false); });
    return () => { cancelled = true; };
  }, [activeProjectId]);

  // Per-project git statuses for rail badges and the Dashboard/Git modules.
  useEffect(() => {
    if (ws.projects.length === 0) return;
    let cancelled = false;
    for (const project of ws.projects) {
      api
        .projectGitStatus(project.id)
        .then((status) => { if (!cancelled) handleGitStatusChange(project.id, status); })
        .catch(() => { /* non-git/missing roots simply report no status */ });
    }
    return () => { cancelled = true; };
  }, [ws.projects, handleGitStatusChange]);

  // Ctrl/Cmd+1..9 → Nth visible rail module; Ctrl/Cmd+B → Module Nav Column;
  // Ctrl/Cmd+J → Module Sub Actions Column (IDE muscle memory).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=\"true\"]")) return;
      if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        handleToggleSidebar();
        return;
      }
      if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        toggleSubActionsColumn();
        return;
      }
      if (e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setFocusMode((cur) => ({ ...cur, enabled: !cur.enabled }));
        return;
      }
      if (/^[1-9]$/.test(e.key)) {
        const mod = visibleModules[Number(e.key) - 1];
        if (mod) {
          e.preventDefault();
          selectModule(mod.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleModules, activeModuleId, toggleSubActionsColumn]);

  // Ctrl/Cmd+K → global command palette (blueprint §4.6). Works even inside
  // inputs/textareas — the palette owns its own Escape/Arrow/Enter keys.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // --- Queue / steer while streaming (blueprint §4.2.2) ---
  const queueRef = useRef<QueuedItem[]>([]);
  queueRef.current = queue;
  const wasRunningRef = useRef(ws.isRunning);
  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = ws.isRunning;
    if (!wasRunning || ws.isRunning) return; // only on the running → idle transition
    const threadId = ws.activeThreadId;
    if (!threadId) return;
    const next = shiftNext(queueRef.current);
    if (!next) return;
    setQueue(next.rest);
    void api
      .sendMessage(threadId, next.item.text)
      .then(() => ws.refreshAll())
      .catch((e: unknown) => {
        ws.setError(e instanceof Error ? e.message : String(e));
        setQueue((cur) => enqueue(cur, next.item.text)); // put it back on failure
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.isRunning]);

  const handleQueueMessage = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setQueue((cur) => enqueue(cur, trimmed));
    composerDirtyRef.current = false;
    setComposer("");
    const threadId = ws.activeThreadId;
    if (threadId) {
      // The queued text replaces the draft — never restore it on reload.
      clearDraft(threadId);
    }
    // NOTE: the local queue is the sole owner of user-typed queued messages.
    // Syncing them into the server queue caused a double-flush race: on turn
    // end both drainQueue (server) and the running→idle effect below sent the
    // same item, and the loser was rejected by pi mid-stream. The server queue
    // remains for system-produced items (subagent notices). See
    // docs/steer-while-streaming-fix-blueprint.md §B.
  };

  const handleSendNow = async (id: string) => {
    const threadId = ws.activeThreadId;
    const item = queueRef.current.find((q) => q.id === id);
    if (!threadId || !item) return;
    setQueue((cur) => dequeue(cur, id));
    try {
      if (ws.isRunning) await api.cancel(threadId);
      await api.sendMessage(threadId, item.text);
      void ws.refreshAll();
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
      setQueue((cur) => enqueue(cur, item.text)); // put it back on failure
    }
  };

  // --- Notifications & read tracking (Bug 8) ---
  // Background threads that finish or error while the user is elsewhere
  // notify per each thread's `notificationLevel`. Focused active thread
  // completions automatically advance `lastReadAt` so they never stay unread.
  // Permission is requested ONLY on an explicit user action (choosing a
  // notifying level in ThreadMenu).
  const threadStatusRef = useRef<Map<string, ThreadStatus>>(new Map());
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const cancelledThreadIdsRef = useRef<Set<string>>(new Set());
  const statusesSeededRef = useRef(false);
  /** Captured `lastReadAt` per thread at open time (before `markThreadRead` advances it). */
  const openLastReadAtRef = useRef<{ threadId: string | null; value: number | null }>({ threadId: null, value: null });
  if (openLastReadAtRef.current.threadId !== ws.activeThreadId) {
    const found = ws.activeThreadId ? ws.threads.find((t) => t.id === ws.activeThreadId) : undefined;
    openLastReadAtRef.current = {
      threadId: ws.activeThreadId,
      value: found && (found.lastReadAt ?? 0) < found.updatedAt ? (found.lastReadAt ?? 0) : null,
    };
  }
  useEffect(() => {
    const windowFocused = typeof document !== "undefined" ? document.hasFocus() : false;
    const result = evaluateThreadTransitions(
      threadStatusRef.current,
      notifiedKeysRef.current,
      statusesSeededRef.current,
      ws.threads,
      ws.activeThreadId,
      windowFocused,
      cancelledThreadIdsRef.current,
    );
    statusesSeededRef.current = result.seeded;
    for (const target of result.markReadTargets) {
      void ws.markThreadRead(target.id, target.updatedAt);
    }
    for (const note of result.notifications) {
      showAgentNotification(note.title, note.body);
    }
  }, [ws.threads, ws.activeThreadId, ws.markThreadRead]);

  // If the active thread finished while the window lacked focus, mark it read
  // when the user returns focus (never hops because updatedAt is preserved).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onFocus = () => {
      const id = activeThreadIdRef.current;
      if (!id) return;
      const active = ws.threads.find((t) => t.id === id);
      if (shouldMarkReadOnSelect(active)) {
        void ws.markThreadRead(id, active!.updatedAt);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ws.threads, ws.markThreadRead]);

  /** Patch a thread; choosing a notifying level is the explicit permission gesture. */
  const patchThreadWithNotifications = (id: string, patch: PatchThreadInput) => {
    if (patch.notificationLevel === "all" || patch.notificationLevel === "input-only") {
      void requestNotificationPermission();
    }
    void ws.patchThread(id, patch);
  };

  // Electron native WebContentsView focus bypasses window keydown: main
  // forwards app shortcuts over the preload bridge, dispatched with the same
  // handlers as the browser keydown listener above.
  const desktopShortcutRef = useRef<{
    visibleModules: typeof visibleModules;
    toggleSidebar: () => void;
    toggleRightPanel: () => void;
    selectModule: (id: string) => void;
  }>({
    visibleModules,
    toggleSidebar: handleToggleSidebar,
    toggleRightPanel: toggleSubActionsColumn,
    selectModule,
  });
  desktopShortcutRef.current = {
    visibleModules,
    toggleSidebar: handleToggleSidebar,
    toggleRightPanel: toggleSubActionsColumn,
    selectModule,
  };
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    return bridge.window.onShortcut((shortcut) => {
      const actions = desktopShortcutRef.current;
      if (shortcut === "toggle-sidebar") {
        actions.toggleSidebar();
        return;
      }
      if (shortcut === "toggle-right-panel") {
        actions.toggleRightPanel();
        return;
      }
      const match = /^module-([1-9])$/.exec(shortcut);
      if (match) {
        const mod = actions.visibleModules[Number(match[1]) - 1];
        if (mod) actions.selectModule(mod.id);
      }
    });
  }, []);

  /** Opens the fresh start page (optionally pre-selected to a project). */
  const startNewThread = (projectId?: string | null) => {
    const threadDefaults = ws.threadSettings;
    const modelPref = parseModelPreference(threadDefaults.defaultModel);
    const preferredProfile = modelPref
      ? ws.profiles.find((p) => p.id === modelPref.profileId)
      : undefined;
    const profile = preferredProfile ?? ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      openSettings();
      return;
    }
    const initialProject = projectId !== undefined ? projectId : readSelectedProjectPref();
    const defaultModel =
      modelPref && preferredProfile && profile.id === preferredProfile.id
        ? modelPref.modelId
        : (profile.defaultModel ?? "");
    setDraft({
      projectId: initialProject,
      branchName: null,
      permissionMode: threadDefaults.defaultPermissionMode,
      profileId: profile.id,
      model: defaultModel,
      effort: profile.defaultEffort ?? null,
    });
    setComposingNew(true);
    // The start page lives on Home (falling back to Chat when Home is hidden).
    selectModule(visibleModules.some((m) => m.id === "home") ? "home" : "chat");
    if (isMobile) setMobileNavOpen(false);
  };

  const handleDraftChange = (patch: Partial<NewThreadDraft>) => {
    setDraft((cur) => {
      const next = { ...cur, ...patch };
      if (patch.projectId !== undefined && patch.projectId !== cur.projectId) {
        writeSelectedProjectPref(next.projectId);
        // A branch belongs to a project: switching projects drops the selection.
        if (!("branchName" in patch)) next.branchName = null;
      }
      return next;
    });
  };

  /** Send from the start page: create the thread lazily, post the first message, select it. */
  const handleSendNewThread = async (message: { text: string; attachments: DraftAttachment[] }): Promise<boolean> => {
    const payload = formatMessageWithAttachments(message.text, message.attachments);
    if (!payload) return false;
    const profile =
      ws.profiles.find((p) => p.id === draft.profileId) ??
      ws.profiles.find((p) => p.status === "ready") ??
      ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      openSettings();
      return false;
    }
    try {
      ws.setError(null);
      const created = await ws.createAndSelectThread({
        projectId: draft.projectId,
        profileId: profile.id,
        title: deriveThreadTitle(message.text),
        ...(draft.model ? { model: draft.model } : {}),
        ...(draft.effort ? { effort: draft.effort } : {}),
        permissionMode: draft.permissionMode,
        ...(draft.branchName ? { branchName: draft.branchName } : {}),
      });
      await api.sendMessage(created.id, payload);
      setComposingNew(false);
      selectModule("chat");
      return true;
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  /** Open the standalone Brainstorm module focused on one board (thread-panel "Open Full Board"). */
  const openBrainstormBoard = (boardId: string) => {
    setBrainstormFocusBoardId(boardId);
    selectModule("brainstorm");
  };

  /** Shared composer-insertion seam (right panel, modules, brainstorm surfaces). */
  const insertComposerDraft = useCallback((text: string) => {
    composerDirtyRef.current = true;
    setComposer((cur) => (cur.trim().length > 0 ? `${cur}\n\n${text}` : text));
  }, []);

  const handleSelectThread = (id: string) => {
    setComposingNew(false);
    const target = ws.threads.find((t) => t.id === id);
    openLastReadAtRef.current = {
      threadId: id,
      value: target && (target.lastReadAt ?? 0) < target.updatedAt ? (target.lastReadAt ?? 0) : null,
    };
    ws.setActiveThreadId(id);
    if (shouldMarkReadOnSelect(target)) {
      void ws.markThreadRead(id, target!.updatedAt);
    }
    // UI-context chips belong to the draft of the thread they were picked in.
    setUiChips([]);
    // Clicking a thread from any module lands in Chat.
    selectModule("chat");
    if (isMobile) setMobileNavOpen(false);
    if (typeof window !== "undefined" && (isMobile || extractThreadIdFromPath(window.location.pathname))) {
      const targetUrl = new URL(`/threads/${encodeURIComponent(id)}`, window.location.origin);
      const currentView = new URLSearchParams(window.location.search).get("view");
      if (currentView) targetUrl.searchParams.set("view", currentView);
      const nextHref = `${targetUrl.pathname}${targetUrl.search}`;
      if (`${window.location.pathname}${window.location.search}` !== nextHref) {
        window.history.pushState(null, "", nextHref);
      }
    }
  };

  /** Resolve which thread/project a clicked link belongs to (context wins). */
  const resolveFileLinkTarget = useCallback((context?: FileLinkContext) => {
    const latest = fileLinkWorkspaceRef.current;
    const contextThreadId = context?.threadId || null;
    const threadId = contextThreadId ?? latest.activeThreadId;
    let projectId: string | null = context?.projectId || null;
    if (!projectId) {
      if (contextThreadId) {
        const thread =
          latest.threads.find((t) => t.id === contextThreadId) ??
          (latest.activeThreadId === contextThreadId ? latest.activeThread : null);
        projectId = thread?.projectId ?? null;
      } else {
        projectId = latest.activeThread?.projectId ?? latest.activeProject?.id ?? null;
      }
    }
    return { threadId: threadId ?? null, projectId };
  }, []);

  /** Delete a thread and drop its preserved right-panel layout (no orphans). */
  const handleDeleteThread = (id: string) => {
    deletePerThreadRightPanelState(id);
    setPerThreadPanels((cur) => {
      if (!(id in cur)) return cur;
      const next = { ...cur };
      delete next[id];
      return next;
    });
    void ws.deleteThread(id);
  };

  const handleDeleteProject = (id: string) => {
    if (id === draft.projectId) {
      setDraft((cur) => ({ ...cur, projectId: null, branchName: null }));
      writeSelectedProjectPref(null);
    }
    void api.deleteProject(id).then(ws.refreshAll);
  };

  const handleCreateProject = async (name: string, rootPath: string) => {
    const created = await api.createProject({ name, rootPath });
    ws.setError(null);
    await ws.refreshAll();
    // Browsed from the start page: adopt the new project into the draft.
    if (composingNew) {
      setDraft((cur) => ({ ...cur, projectId: created.id, branchName: null }));
      writeSelectedProjectPref(created.id);
    }
  };

  /** Surface a server error's own message (never the raw fetch wrapper). */
  const reportApiError = useCallback((e: unknown) => {
    fileLinkWorkspaceRef.current.setError(
      e instanceof ApiError && typeof e.json?.error === "string" && e.json.error.length > 0
        ? e.json.error
        : e instanceof Error
          ? e.message
          : String(e),
    );
  }, []);

  /**
   * Safe server-backed launcher: VS Code / Cursor / Zed / OS file manager.
   * Phase T9 D1: prefers the thread's active worktree (`POST /api/threads/:id/open-in`)
   * and falls back to the project-root route when that endpoint is missing.
   */
  const handleOpenInApp = async (app: OpenInAppInput["app"]) => {
    const threadId = ws.activeThreadId;
    const projectId = ws.activeThread?.projectId;
    if (!threadId && !projectId) {
      ws.setError("This thread has no project to open.");
      return;
    }
    try {
      if (threadId) {
        await api.openThreadIn(threadId, { app });
        return;
      }
      await api.openProjectInApp(projectId!, app);
    } catch (e: unknown) {
      if (isMissingEndpoint(e) && projectId) {
        try {
          await api.openProjectInApp(projectId, app);
        } catch (e2: unknown) {
          reportApiError(e2);
        }
      } else {
        reportApiError(e);
      }
    }
  };

  /**
   * Phase T9 D1: open a clickable `file:line` reference in an IDE — thread
   * worktree first (with path/line/column), then project root, then the
   * app-only fallback for older servers.
   */
  const handleOpenFileReference = useCallback(
    async (app: OpenInAppInput["app"], ref: FileReference, context?: FileLinkContext) => {
      const target = resolveFileLinkTarget(context);
      const payload = buildOpenInPayload(ref, app);
      try {
        if (target.threadId) {
          await api.openThreadIn(target.threadId, payload);
          return;
        }
        if (target.projectId) {
          await api.openProjectInPath(target.projectId, payload);
          return;
        }
        fileLinkWorkspaceRef.current.setError("This file link has no project or thread to open.");
      } catch (e: unknown) {
        if (isMissingEndpoint(e) && target.projectId) {
          try {
            await api.openProjectInApp(target.projectId, app);
          } catch (e2: unknown) {
            reportApiError(e2);
          }
        } else {
          reportApiError(e);
        }
      }
    },
    [reportApiError, resolveFileLinkTarget],
  );

  const handleOpenFileInPanel = useCallback(
    (ref: FileReference, context?: FileLinkContext) => {
      // Directories and out-of-project absolute targets cannot be read in the
      // Files tab; send those through the external-app launcher for the origin.
      if (ref.insideProject === false || ref.isDirectory) {
        void handleOpenFileReference("vscode", ref, context);
        return;
      }
      const target = resolveFileLinkTarget(context);
      if (!target.projectId) {
        fileLinkWorkspaceRef.current.setError("This file link has no project to open.");
        return;
      }
      fileOpenTokenRef.current += 1;
      setFileOpenRequest({
        path: ref.path,
        token: fileOpenTokenRef.current,
        projectId: target.projectId,
      });
      // Focus existing Files tab or add one, and open the right panel.
      const current = rightPanelRef.current;
      const existingFilesTab = current.tabs.find((t) => t.kind === "files");
      if (existingFilesTab) {
        applyRightPanel({ ...current, open: true, activeTabId: existingFilesTab.id });
      } else {
        applyRightPanel(addPanelTab(current, { id: newTabId(), kind: "files", title: "Files" }));
      }
    },
    [applyRightPanel, handleOpenFileReference, resolveFileLinkTarget],
  );

  /**
   * Right-panel Parallel Chat: create a fresh thread (same project/profile as
   * the active one when possible) and open it in a new panel tab — the main
   * workspace thread stays untouched.
   */
  const createParallelThread = async (): Promise<string | null> => {
    const profile = ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      return null;
    }
    try {
      const created = await api.createThread({
        projectId: ws.activeThread?.projectId ?? null,
        profileId: profile.id,
        title: "Parallel Thread",
        ...(ws.activeThread?.model ? { model: ws.activeThread.model } : {}),
      });
      void ws.refreshAll();
      applyRightPanel(
        addPanelTab(rightPanelRef.current, { id: newTabId(), kind: "chat", title: created.title, threadId: created.id }),
      );
      return created.id;
    } catch (e: unknown) {
      reportApiError(e);
      return null;
    }
  };

  const handleSend = async () => {
    // Phase T9 D3: attached UI-context chips serialize into the message ahead
    // of the draft text (token-lean Markdown via formatUiContextPrompt).
    const chipText = uiChips.map(formatUiContextPrompt).join("\n\n");
    const basePayload = formatMessageWithAttachments(composer, attachments);
    const payload = chipText ? (basePayload ? `${chipText}\n\n${basePayload}` : chipText) : basePayload;
    const threadId = ws.activeThreadId;
    if (!payload || !threadId) return;
    const prevComposer = composer;
    const prevAttachments = attachments;
    setComposer("");
    setAttachments([]);
    composerDirtyRef.current = false;
    try {
      await api.sendMessage(threadId, payload);
      // Chips are only dropped once the message is safely on its way.
      setUiChips([]);
      clearDraft(threadId);
      for (const att of prevAttachments) {
        if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
      }
      void ws.refreshAll();
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
      setComposer(prevComposer);
      setAttachments(prevAttachments);
      composerDirtyRef.current = true;
    }
  };

  /**
   * Thread export (blueprint §4.4.6): the server-rendered file when the
   * Track A endpoint exists, otherwise a client-side build from the loaded
   * timeline (active thread) or a fresh events fetch (any thread).
   */
  const exportThread = async (thread: ThreadRecord, format: ThreadExportFormat) => {
    try {
      const server = await api.exportThread(thread.id, format);
      if (server.ok && server.data && server.data.trim().length > 0) {
        triggerDownload(exportFileName(thread.title, format), server.data, exportMimeType(format));
        return;
      }
      const items =
        thread.id === ws.activeThreadId
          ? ws.timeline
          : foldTimeline(await api.events(thread.id, 0), false);
      const content =
        format === "md" ? timelineToMarkdown(thread.title, items) : timelineToJson(thread.id, thread.title, items);
      if (!triggerDownload(exportFileName(thread.title, format), content, exportMimeType(format))) {
        ws.setError("Export failed: this environment cannot download files.");
      }
    } catch (e: unknown) {
      reportApiError(e);
    }
  };

  /** Retry the failed turn: server endpoint when present, else re-send the last user message. */
  const handleRetryTurn = async () => {
    const threadId = ws.activeThreadId;
    if (!threadId) return;
    try {
      await api.retryThread(threadId);
    } catch (e: unknown) {
      if (!isMissingEndpoint(e)) {
        reportApiError(e);
        return;
      }
      const lastUser = [...ws.timeline].reverse().find((i): i is Extract<TimelineItem, { kind: "user" }> => i.kind === "user");
      if (!lastUser) {
        ws.setError("Nothing to retry — no user message in this thread yet.");
        return;
      }
      try {
        await api.sendMessage(threadId, lastUser.text);
      } catch (e2: unknown) {
        reportApiError(e2);
        return;
      }
    }
    void ws.refreshAll();
  };

  /** Edit & resend on a user message: load its text back into the composer. */
  const handleEditUserMessage = (text: string) => {
    handleComposerChange(text);
    setFocusToken((n) => n + 1);
  };

  /** Composer `/` palette actions that need the active thread. */
  const handleComposerCommand = async (command: "compact" | "reset" | "export") => {
    const threadId = ws.activeThreadId;
    if (!threadId || !ws.activeThread) return;
    try {
      if (command === "compact") {
        await api.compactThread(threadId);
        void ws.refreshThreadContext(threadId);
      } else if (command === "reset") {
        await api.resetThreadContext(threadId);
        void ws.refreshThreadContext(threadId);
      } else {
        await exportThread(ws.activeThread, "md");
      }
    } catch (e: unknown) {
      reportApiError(e);
    }
  };

  /** Open (or focus) a right-panel tab of a built-in kind. */
  const openPanelTab = (kind: RightPanelTabKind, title: string) => {
    applyRightPanel(addPanelTab(rightPanelRef.current, { id: newTabId(), kind, title }));
  };

  const renderNoProfiles = () => (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-[var(--muted-foreground)]">
      <div className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]">
        <BrandMark className="h-5 w-5 text-[var(--primary)]" />
        <span>Noodlecup</span>
      </div>
      <p className="text-sm">Add a provider account or API key first to get started.</p>
      <Button variant="default" size="lg" onClick={() => openSettings()}>
        <SlidersHorizontal className="h-3.5 w-3.5" />
        <span>Providers &amp; Accounts</span>
      </Button>
    </div>
  );

  const renderStartPage = () =>
    ws.profiles.length === 0 ? (
      renderNoProfiles()
    ) : (
      <NewThreadView
        projects={ws.projects}
        profiles={ws.profiles}
        discoveries={ws.discoveries}
        discoverLoading={ws.discoverLoading}
        draft={draft}
        onDraftChange={handleDraftChange}
        onOpenModelSelector={() => { void ws.ensureAllDiscovered(); }}
        onBrowseFolder={() => setBrowseOpen(true)}
        onSend={handleSendNewThread}
      />
    );

  const renderChatSurface = () => {
    if (composingNew || !ws.activeThread) return renderStartPage();
    return (
      <>
        <BlockErrorBoundary
          key={ws.activeThreadId ?? "__none__"}
          label="Could not render this thread timeline. Try switching threads or refreshing."
        >
          <ThreadSubagentsPanel
            parent={threadSubagents.parent}
            subagents={threadSubagents.subagents}
            onOpenInPanel={openSubagentInPanel}
            onOpenThread={handleSelectThread}
          />
          <Timeline
            key={ws.activeThreadId ?? "__none__"}
            threadId={ws.activeThreadId}
            initialLastReadAt={openLastReadAtRef.current.threadId === ws.activeThreadId ? openLastReadAtRef.current.value : null}
            items={ws.timeline}
            rawEvents={ws.rawRecords}
            recordsLength={ws.recordsLength}
            isRunning={ws.isRunning}
            hasMoreEarlier={ws.hasMoreEarlier}
            loadingEarlier={ws.loadingEarlier}
            lazyNotice={ws.lazyNotice}
            onLoadEarlier={ws.loadEarlierEvents}
            onPermission={async (reqId, decision) => {
              if (ws.activeThreadId) await api.permission(ws.activeThreadId, reqId, decision);
            }}
            onPermissionAll={async (decision) => {
              if (ws.activeThreadId) await api.permissionAll(ws.activeThreadId, decision);
            }}
            onForkThread={(upToSeq) => {
              if (ws.activeThreadId) void ws.forkThread(ws.activeThreadId, upToSeq);
            }}
            onAskAI={(prompt) => handleComposerChange(prompt)}
            onEditUserMessage={handleEditUserMessage}
            onRetry={() => void handleRetryTurn()}
            openSearchRequest={searchRequestToken}
            threadTitle={ws.activeThread.title}
            projectId={ws.activeProject?.id ?? null}
            projectRootPath={ws.activeProject?.rootPath ?? null}
            onOpenFileInPanel={handleOpenFileInPanel}
            onOpenFileReference={handleOpenFileReference}
            onOpenThread={handleSelectThread}
            onOpenUrl={handleOpenUrlInBrowser}
            threadError={ws.activeThread.status === "error" ? ws.activeThread.lastError : null}
          />
        </BlockErrorBoundary>
        <MessageQueueBar
          items={queue}
          onRemove={(id) => setQueue((cur) => dequeue(cur, id))}
          onReorder={(id, direction) => setQueue((cur) => reorderQueueItem(cur, id, direction))}
          onSendNow={(id) => void handleSendNow(id)}
          onEdit={(id, text) => setQueue((cur) => editQueueItem(cur, id, text))}
          onClear={() => setQueue([])}
        />
        {ws.activeThread.autoResumeAt && !ws.activeThread.autoResumeCancelled ? (
          <div className="mx-3 mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1.5 text-xs text-[var(--muted-foreground)]">
            <span>
              Auto-resume scheduled for {new Date(ws.activeThread.autoResumeAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
            <button
              type="button"
              onClick={() => void ws.cancelAutoResume(ws.activeThread!.id)}
              className="cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
            >
              Cancel
            </button>
          </div>
        ) : null}
        <Composer
          value={composer}
          onChange={handleComposerChange}
          onSend={() => void handleSend()}
          onQueue={handleQueueMessage}
          onStop={() => {
            if (ws.activeThreadId) {
              cancelledThreadIdsRef.current.add(ws.activeThreadId);
              void api.cancel(ws.activeThreadId).then(ws.refreshAll);
            }
          }}
          isRunning={ws.isRunning}
          model={ws.activeThread.model ?? ""}
          profiles={ws.profiles}
          activeProfileId={ws.activeThread.profileId}
          discoveries={ws.discoveries}
          discoverLoading={ws.discoverLoading}
          effort={ws.activeThread.effort ?? null}
          onOpenModelSelector={() => { void ws.ensureAllDiscovered(); }}
          onSelectModel={({ profileId, model, effort }) => { void ws.patchActive({ profileId, model, effort }); }}
          onEffortChange={(effort) => { void ws.patchActive({ effort }); }}
          attachments={attachments}
          onAttachmentsChange={setAttachments}
          uiContextChips={uiChips}
          onRemoveUiContextChip={(id) => setUiChips((cur) => cur.filter((c) => c.id !== id))}
          threadId={ws.activeThreadId}
          threads={ws.threads}
          projectId={ws.activeThread.projectId}
          onRunCommand={(command) => void handleComposerCommand(command)}
          focusToken={focusToken}
          suggestNextPrompt={ws.threadSettings.suggestNextPrompt}
        />
        <ComposerStatusBar
          thread={ws.activeThread}
          project={ws.activeProject}
          gitInfo={gitStatus ? { isGitRepo: gitStatus.isGitRepo, branch: gitStatus.branch, detached: gitStatus.detached } : null}
          worktreeLabel={gitStatus?.isGitRepo ? gitStatus.worktreeLabel : null}
          wsState={ws.wsState}
          branchSlot={
            <GitBranchSelector
              projectId={activeProjectId}
              status={gitStatus}
              loading={gitLoading}
              onStatusChange={setGitStatus}
              onError={(m) => ws.setError(m)}
            />
          }
          contextSlot={
            <ContextMeter
              threadId={ws.activeThread.id}
              context={ws.threadContext}
              capabilities={ws.activeCapabilities}
              isRunning={ws.isRunning}
              onRefresh={() => void ws.refreshThreadContext(ws.activeThread!.id)}
              onError={(m) => ws.setError(m)}
            />
          }
          onPatch={(patch) => void ws.patchActive(patch)}
        />
      </>
    );
  };

  const seededThreadContexts = useMemo(
    () =>
      ws.activeThreadId && ws.threadContext
        ? { [ws.activeThreadId]: ws.threadContext }
        : {},
    [ws.activeThreadId, ws.threadContext],
  );

  const moduleContext: ModuleContext = {
    projects: ws.projects,
    profiles: ws.profiles,
    threads: ws.threads,
    activeThreadId: ws.activeThreadId,
    gitStatuses,
    openThread: handleSelectThread,
    startNewThread,
    openProviders: () => openSettings(),
    refreshAll: ws.refreshAll,
    threadContexts: seededThreadContexts,
    onError: (m) => ws.setError(m),
    onGitStatusChange: handleGitStatusChange,
    renderHome: renderStartPage,
    renderChat: renderChatSurface,
    insertComposerText: insertComposerDraft,
    sendToComposer: insertComposerDraft,
    brainstormTick: ws.brainstormTick,
    lastBrainstormUpdate: ws.lastBrainstormUpdate,
    openBrainstormBoard,
    brainstormFocusBoardId,
    threadSettings: ws.threadSettings,
    onUpdateThreadSettings: ws.updateThreadSettings,
    hasActiveThread: ws.activeThreadId !== null,
    harnesses: ws.harnesses,
    secretBackend: ws.secretBackend,
    theme,
    onToggleTheme: toggleTheme,
    onSetTheme: setTheme,
    focusMode,
    onChangeFocusMode: setFocusMode,
    settingsNotice: ws.error,
    onDismissSettingsNotice: () => ws.setError(null),
    onSettingsChanged: ws.refreshAll,
    openSettings,
    discoveries: ws.discoveries,
    discoverLoading: ws.discoverLoading,
    onDiscoveryUpdated: ws.setDiscovery,
    mcpServersTick: ws.mcpServersTick,
  };

  const moduleBadges = Object.fromEntries(
    builtinModules.map((m) => [m.id, m.getBadge ? m.getBadge(moduleContext) : null]),
  );

  // Everything the docked right panel's tabs need from the shell.
  const rightPanelDeps: RightPanelDeps = {
    thread: ws.activeThread,
    project: ws.activeProject,
    profile: ws.activeProfile,
    gitStatus,
    threadContext: ws.threadContext,
    threads: ws.threads,
    projects: ws.projects,
    profiles: ws.profiles,
    discoveries: ws.discoveries,
    discoverLoading: ws.discoverLoading,
    gitStatuses,
    gitDiffTick: ws.gitDiffTick,
    fileOpenRequest,
    browserOpenRequest,
    ensureAllDiscovered: () => { void ws.ensureAllDiscovered(); },
    createParallelThread,
    activeModuleId,
    onError: (message) => ws.setError(message),
    // Browser recipes "Run in chat" + Brainstorm "Send to Composer": append
    // the text to the composer draft (shared seam).
    onInsertComposerText: insertComposerDraft,
    brainstormTick: ws.brainstormTick,
    lastBrainstormUpdate: ws.lastBrainstormUpdate,
    theme,
    openBrainstormBoard,
    // Phase T9 D3: Element Picker attaches structured, removable UI chips.
    onAttachUiContextChip: (chip) => {
      setUiChips((cur) => [...cur, { ...chip, id: newTabId() }]);
    },
    // Blueprint §7.5: Subagents tab helpers (promote to main view / focus in panel).
    openThread: handleSelectThread,
    openSubagentInPanel,
    onOpenFileInPanel: handleOpenFileInPanel,
    onOpenFileReference: handleOpenFileReference,
    onOpenUrl: handleOpenUrlInBrowser,
  };

  // Ctrl+K palette entries: threads, modules, and shell actions (blueprint §4.6).
  const commandEntries: CommandPaletteAction[] = [
    ...ws.threads.map((t) => ({
      id: `thread:${t.id}`,
      kind: "thread" as const,
      label: t.title,
      ...(t.archivedAt != null ? { hint: "archived" } : {}),
      run: () => handleSelectThread(t.id),
    })),
    ...visibleModules.map((m) => ({
      id: `module:${m.id}`,
      kind: "module" as const,
      label: `Go to ${m.label}`,
      run: () => selectModule(m.id),
    })),
    { id: "action:new-thread", kind: "action" as const, label: "New thread", run: () => startNewThread() },
    { id: "action:toggle-nav", kind: "action" as const, label: "Toggle Module Nav", hint: "Ctrl+B", run: handleToggleSidebar },
    { id: "action:toggle-sub-actions", kind: "action" as const, label: "Toggle Sub Actions", hint: "Ctrl+J", run: toggleSubActionsColumn },
    { id: "action:toggle-theme", kind: "action" as const, label: "Toggle theme", run: toggleTheme },
    {
      id: "action:search-thread",
      kind: "action" as const,
      label: "Search in thread",
      hint: "Ctrl+F",
      run: () => setSearchRequestToken((n) => n + 1),
    },
    {
      id: "action:export-thread",
      kind: "action" as const,
      label: "Export current thread (Markdown)",
      run: () => {
        if (ws.activeThread) void exportThread(ws.activeThread, "md");
      },
    },
    { id: "action:open-diff", kind: "action" as const, label: "Open Git Diff", run: () => openPanelTab("diff", "Git Diff") },
    { id: "action:open-terminal", kind: "action" as const, label: "Open Terminal", run: () => openPanelTab("terminal", "Terminal") },
    { id: "action:open-browser", kind: "action" as const, label: "Open Browser", run: () => openPanelTab("browser", "Browser") },
  ];

  // --- Canonical 4-column shell composition ---
  const errorBanner = ws.error ? (
    <div className="flex items-center gap-2 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-4 py-1.5 text-xs text-[var(--destructive-text)]">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">{ws.error}</span>
      <button type="button" className="cursor-pointer rounded p-0.5 hover:bg-[var(--state-hover)]" onClick={() => ws.setError(null)} aria-label="Dismiss error">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null;

  const rawNavNode = activeModule?.hasThreadSidebar ? (
    <Sidebar
      collapsed={false}
      onToggleCollapse={handleToggleSidebar}
      projects={ws.projects}
      profiles={ws.profiles}
      threads={ws.threads}
      activeThreadId={ws.activeThreadId}
      onSelectThread={handleSelectThread}
      onNewThread={() => startNewThread()}
      onNewThreadForProject={(projectId) => startNewThread(projectId)}
      onAddProject={() => setBrowseOpen(true)}
      onManageProjects={() => setManageOpen(true)}
      onDeleteProject={handleDeleteProject}
      onOpenProviders={() => openSettings()}
      onPatchThread={patchThreadWithNotifications}
      onDeleteThread={handleDeleteThread}
      onRegenerateTitle={(id) => void ws.regenerateThreadTitle(id)}
      onExportThread={(thread, format) => void exportThread(thread, format)}
      snoozeOptions={ws.threadSettings.snoozeOptions}
      onSnoozeThread={(id, until) => void ws.snoozeThread(id, until)}
      onSettleThread={(id, settled) => void ws.settleThread(id, settled)}
      theme={theme}
      onToggleTheme={toggleTheme}
      hideFooter
      // Mobile drawer owns one single width (fluid `w-full`); the desktop nav
      // column keeps its shell-resizable inline width.
      width={isMobile ? undefined : activeLayout.navWidth}
    />
  ) : (
    activeModule?.renderNav?.(moduleContext) ?? null
  );

  const navNode =
    isMobile && activeModuleId === "settings" && rawNavNode ? (
      <div
        className="flex min-h-0 flex-1 flex-col"
        onClick={(e) => {
          const btn = (e.target as HTMLElement | null)?.closest("button");
          if (btn) setMobileNavOpen(false);
        }}
      >
        {rawNavNode}
      </div>
    ) : (
      rawNavNode
    );

  const chatTopBar =
    activeModuleId === "chat" && ws.activeThread && !composingNew ? (
      <WorkspaceTopBar
        thread={ws.activeThread}
        project={ws.activeProject}
        onPatch={(patch) => patchThreadWithNotifications(ws.activeThread!.id, patch)}
        onRegenerate={() => void ws.regenerateThreadTitle(ws.activeThread!.id)}
        onDelete={() => void ws.deleteThread(ws.activeThread!.id)}
        onRenameCommit={(title) => void ws.patchActive({ title })}
        onOpenInApp={(app) => void handleOpenInApp(app)}
        onExport={(format) => {
          if (ws.activeThread) void exportThread(ws.activeThread, format);
        }}
        threads={ws.threads}
        onOpenThread={handleSelectThread}
      />
    ) : null;

  // Universal Sub Actions Column is always available (custom slot, Chat's
  // RightPanel, or the inherited-info fallback), so its open state alone
  // decides where the PanelRight corner toggle renders.
  const showSubActionsColumn = activeLayout.subActionsOpen;

  const cornerToggleClass =
    "nc-no-drag inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

  // Top-left corner (Module Column Top Bar): hide/show Module Nav Column.
  const navToggleButton = (
    <button
      type="button"
      onClick={handleToggleSidebar}
      aria-pressed={hasModuleNav && activeLayout.navOpen}
      aria-label={activeLayout.navOpen ? "Hide Module Nav Column" : "Show Module Nav Column"}
      title={activeLayout.navOpen ? "Hide Module Nav Column (Ctrl/Cmd+B)" : "Show Module Nav Column (Ctrl/Cmd+B)"}
      className={`${cornerToggleClass} ${hasModuleNav && activeLayout.navOpen ? "bg-[var(--state-active)] text-[var(--foreground)]" : ""}`}
    >
      <PanelLeft className="h-4 w-4" aria-hidden />
    </button>
  );

  // Top-right corner: hide/show Module Sub Actions Column. Rendered at the
  // right end of the Sub Actions Top Bar when open; falls back to the right
  // end of the Workspace Top Bar when collapsed (composition below).
  const subActionsToggleButton = (
    <button
      type="button"
      onClick={toggleSubActionsColumn}
      aria-pressed={showSubActionsColumn}
      aria-label={showSubActionsColumn ? "Hide Module Sub Actions Column" : "Show Module Sub Actions Column"}
      title={showSubActionsColumn ? "Hide Sub Actions column (Ctrl/Cmd+J)" : "Show Sub Actions column (Ctrl/Cmd+J)"}
      className={`${cornerToggleClass} ${showSubActionsColumn ? "bg-[var(--state-active)] text-[var(--foreground)]" : ""}`}
    >
      <PanelRight className="h-4 w-4" aria-hidden />
    </button>
  );

  const workspaceHeaderNode = (
    <div className="flex w-full min-w-0 items-center gap-1 md:gap-2">
      {isMobile && hasModuleNav ? (
        <span className="flex shrink-0 items-center pl-1.5">{navToggleButton}</span>
      ) : null}
      {chatTopBar ??
        activeModule?.workspaceHeader?.(moduleContext) ?? (
          <span className="min-w-0 flex-1 truncate pl-3 text-[13px] font-semibold tracking-tight text-[var(--foreground)]">
            {activeModule?.label}
          </span>
        )}
      {!showSubActionsColumn ? (
        <span className="ml-auto flex shrink-0 items-center pr-2">{subActionsToggleButton}</span>
      ) : null}
    </div>
  );

  const workspaceNode = activeModule ? (
    activeModule.renderWorkspace?.(moduleContext) ?? activeModule.render(moduleContext)
  ) : (
    renderStartPage()
  );

  const subActionsNode = activeModule?.renderSubActions ? (
    activeModule.renderSubActions(moduleContext)
  ) : activeModuleId === "chat" ? (
    <RightPanel
      key={ws.activeThreadId ?? "__global__"}
      embedded
      state={rightPanel}
      onChange={updateRightPanel}
      moduleContext={moduleContext}
      deps={rightPanelDeps}
    />
  ) : activeModule ? (
    // Universal fallback: inherited module info + `+` module switcher, so
    // the Sub Actions column is usable in every module. Keyed by module so
    // a switched-in module never leaks across a rail switch.
    <UniversalSubActions key={activeModuleId} module={activeModule} moduleContext={moduleContext} />
  ) : null;

  const subActionsHeaderNode = (
    <>
      {activeModule?.subActionsHeader?.(moduleContext)}
      <span className="ml-auto flex shrink-0 items-center">{subActionsToggleButton}</span>
    </>
  );

  const shell = (
    <FourColumnShell
      mobile={isMobile}
      layout={effectiveFocusLayout(activeLayout, focusMode)}
      onLayoutChange={handleShellLayoutChange}
      hideModuleColumn={focusMode.enabled && focusMode.hideRail}
      navLocked={activeLayout.navLocked}
      subActionsLocked={activeLayout.subActionsLocked}
      onToggleNavLock={toggleNavLock}
      onToggleSubActionsLock={toggleSubActionsLock}
      moduleColumnHeader={navToggleButton}
      moduleColumn={
        <ActivityRail
          orientation={isMobile ? "horizontal" : "vertical"}
          modules={visibleModules}
          hiddenModules={hiddenModules}
          activeModuleId={activeModuleId}
          onSelectModule={selectModule}
          badges={moduleBadges}
          showBadges={normalizedPrefs.showBadges}
          onOpenSettings={() => openSettings()}
          onCustomizeRail={() => setCustomizeOpen(true)}
        />
      }
      moduleColumnFooter={
        <ModuleColumnLogoButton active={activeModuleId === "about"} onClick={() => selectModule("about")} />
      }
      nav={navNode}
      navHeader={activeModule?.hasThreadSidebar ? undefined : activeModule?.navHeader?.(moduleContext)}
      navFooter={activeModule?.navFooter?.(moduleContext)}
      workspace={workspaceNode}
      workspaceHeader={workspaceHeaderNode}
      workspaceFooter={activeModule?.workspaceFooter?.(moduleContext)}
      subActions={subActionsNode}
      subActionsHeader={subActionsHeaderNode}
      subActionsFooter={activeModule?.subActionsFooter?.(moduleContext)}
    />
  );

  return (
    <FileIconThemeProvider themeMode={theme}>
    <div className="relative flex h-full flex-col bg-[var(--canvas)] text-[var(--foreground)]">
      {focusMode.enabled ? (
        <button
          type="button"
          onClick={() => setFocusMode((cur) => ({ ...cur, enabled: false }))}
          title="Exit focus mode (Ctrl+Shift+Z)"
          aria-label="Exit focus mode"
          className="fixed top-2 right-2 z-50 cursor-pointer rounded-full border border-[var(--border)] bg-[var(--surface-raised)]/85 px-2.5 py-1 text-[11px] font-medium text-[var(--muted-foreground)] opacity-45 backdrop-blur-sm transition hover:bg-[var(--surface-raised)] hover:text-[var(--foreground)] hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:outline-none"
        >
          Exit focus · Ctrl+Shift+Z
        </button>
      ) : null}
      {errorBanner}
      <FolderBrowserDialog
        open={browseOpen}
        onClose={() => setBrowseOpen(false)}
        title="Add Project"
        initialPath={ws.threadSettings.projectStartDir || undefined}
        cloneIntoHostFolders={ws.threadSettings.cloneIntoHostFolders}
        onCloned={ws.refreshAll}
        onPick={(folderPath, projectName) => handleCreateProject(projectName, folderPath)}
      />
      <ManageProjectsDialog
        open={manageOpen}
        onClose={() => setManageOpen(false)}
        projects={ws.projects}
        threads={ws.threads}
        onChanged={ws.refreshAll}
        onCreateProject={handleCreateProject}
      />
      <CustomizeRailDialog
        open={customizeOpen}
        onClose={() => setCustomizeOpen(false)}
        modules={builtinModules}
        prefs={normalizedPrefs}
        onChange={updateRailPrefs}
        onReset={() => updateRailPrefs(defaultRailPrefs(builtinModules))}
      />
      <CommandPalette
        open={commandOpen}
        entries={commandEntries}
        onClose={() => setCommandOpen(false)}
      />
      <div className="flex min-h-0 flex-1 flex-col">
        {activeModule?.wrapSlots ? activeModule.wrapSlots(shell, moduleContext) : shell}
      </div>
    </div>
    </FileIconThemeProvider>
  );
}
