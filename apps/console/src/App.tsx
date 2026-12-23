import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, SlidersHorizontal, X } from "lucide-react";
import type { GitStatus, OpenInAppInput } from "@noodlecup/domain";
import { api, ApiError } from "./api.js";
import { ActivityRail } from "./components/ActivityRail.js";
import { BrandMark } from "./components/BrandMark.js";
import { Composer } from "./components/Composer.js";
import { ComposerStatusBar } from "./components/ComposerStatusBar.js";
import { CustomizeRailDialog } from "./components/CustomizeRailDialog.js";
import { ContextMeter } from "./components/ContextMeter.js";
import { FolderBrowserDialog } from "./components/FolderBrowserDialog.js";
import { GitBranchSelector } from "./components/GitBranchSelector.js";
import { ManageProjectsDialog } from "./components/ManageProjectsDialog.js";
import { NewThreadView, type NewThreadDraft } from "./components/NewThreadView.js";
import { RightPanel, type RightPanelDeps } from "./components/RightPanel.js";
import { FourColumnShell } from "./components/shell/FourColumnShell.js";
import { Sidebar } from "./components/Sidebar.js";
import { Timeline } from "./components/Timeline.js";
import { WorkspaceTopBar } from "./components/WorkspaceTopBar.js";
import { Button } from "./components/ui/button.js";
import { formatMessageWithAttachments, type DraftAttachment } from "./lib/attachments.js";
import { getDesktopBridge } from "./lib/desktopBridge.js";
import { deriveThreadTitle } from "./lib/format.js";
import { readThemePref, writeThemePref, type ThemeMode } from "./lib/prefs.js";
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
} from "./lib/rightPanelPrefs.js";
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
  updateModuleShellLayout,
  writeShellLayoutPrefs,
  type ModuleShellLayout,
  type ShellLayoutPrefs,
} from "./lib/shellLayoutPrefs.js";
import { builtinModules, getModule } from "./modules/registry.js";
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
  const ws = useWorkspace();
  const [theme, setTheme] = useState<ThemeMode>(readThemePref);
  // Canonical 4-column shell layout, persisted per module (`noodlecup:shell-layout`).
  const [shellPrefs, setShellPrefs] = useState<ShellLayoutPrefs>(() => readShellLayoutPrefs());
  const [railPrefs, setRailPrefs] = useState<RailPrefs>(() => readRailPrefs(builtinModules));
  const [customizeOpen, setCustomizeOpen] = useState(false);
  /** Explicitly chosen module; `null` means "resolve from startup prefs". */
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [gitStatuses, setGitStatuses] = useState<Record<string, GitStatus>>({});
  const [browseOpen, setBrowseOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);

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

  // Thread switch: immediately resolve that thread's preserved panel layout
  // (or the default on first open). The <RightPanel key={threadId}> remount
  // swaps all tab contents with it.
  useEffect(() => {
    setRightPanel(resolveThreadPanelState(ws.activeThreadId, globalPanelRef.current, perThreadPanelsRef.current));
  }, [ws.activeThreadId]);

  // Live Settings → rail sync: any writeRailPrefs (settings sections, the
  // customize dialog) fires `noodlecup:rail-prefs-changed`; apply showBadges /
  // startupModule changes immediately — no reload.
  useEffect(() => subscribeRailPrefs((prefs) => setRailPrefs(prefs)), []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    writeThemePref(theme);
  }, [theme]);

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
    setRailPrefs((cur) => {
      const next = recordActiveModule(cur, id, builtinModules);
      writeRailPrefs(next);
      return next;
    });
  };

  // --- Canonical 4-column shell layout (per module) ---
  const storedLayout = getModuleShellLayout(shellPrefs, activeModuleId);
  // Chat's Sub Actions width/open stay synced with the right-panel state so
  // per-thread tab memory (`rightPanelPrefs`) keeps working untouched.
  const activeLayout: ModuleShellLayout =
    activeModuleId === "chat"
      ? { ...storedLayout, subActionsOpen: rightPanel.open, subActionsWidth: rightPanel.width }
      : storedLayout;

  const updateShellLayout = useCallback((moduleId: string, patch: Partial<ModuleShellLayout>) => {
    setShellPrefs((cur) => {
      const next = updateModuleShellLayout(cur, moduleId, patch);
      writeShellLayoutPrefs(next);
      return next;
    });
  }, []);

  const handleShellLayoutChange = useCallback(
    (patch: Partial<ModuleShellLayout>) => {
      updateShellLayout(activeModuleId, patch);
      if (
        activeModuleId === "chat" &&
        (patch.subActionsOpen !== undefined || patch.subActionsWidth !== undefined)
      ) {
        const cur = rightPanelRef.current;
        applyRightPanel({
          ...cur,
          open: patch.subActionsOpen ?? cur.open,
          width: patch.subActionsWidth ?? cur.width,
        });
      }
    },
    [activeModuleId, applyRightPanel, updateShellLayout],
  );

  // Sync Chat shell width/open into prefs whenever the right panel changes
  // elsewhere (WorkspaceTopBar toggle, parallel-tab creation, Ctrl/Cmd+J).
  useEffect(() => {
    if (activeModuleId !== "chat") return;
    setShellPrefs((cur) => {
      const stored = getModuleShellLayout(cur, "chat");
      if (stored.subActionsOpen === rightPanel.open && stored.subActionsWidth === rightPanel.width) return cur;
      const next = updateModuleShellLayout(cur, "chat", {
        subActionsOpen: rightPanel.open,
        subActionsWidth: rightPanel.width,
      });
      writeShellLayoutPrefs(next);
      return next;
    });
  }, [activeModuleId, rightPanel.open, rightPanel.width]);

  const hasModuleNav = !!activeModule?.hasThreadSidebar || !!activeModule?.renderNav;

  /** Ctrl/Cmd+B: toggle the Module Nav Column for the active module. */
  const handleToggleSidebar = () => {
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
    if (activeModuleId === "chat") {
      toggleRightPanel();
      return;
    }
    updateShellLayout(activeModuleId, { subActionsOpen: !activeLayout.subActionsOpen });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModuleId, activeLayout.subActionsOpen, toggleRightPanel, updateShellLayout]);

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
    const profile = ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      openSettings();
      return;
    }
    const initialProject = projectId !== undefined ? projectId : readSelectedProjectPref();
    setDraft({
      projectId: initialProject,
      branchName: null,
      permissionMode: "prompt",
      profileId: profile.id,
      model: profile.defaultModel ?? "",
      effort: profile.defaultEffort ?? null,
    });
    setComposingNew(true);
    // The start page lives on Home (falling back to Chat when Home is hidden).
    selectModule(visibleModules.some((m) => m.id === "home") ? "home" : "chat");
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

  const handleSelectThread = (id: string) => {
    setComposingNew(false);
    ws.setActiveThreadId(id);
    // Clicking a thread from any module lands in Chat.
    selectModule("chat");
  };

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
  const reportApiError = (e: unknown) => {
    ws.setError(
      e instanceof ApiError && typeof e.json?.error === "string" && e.json.error.length > 0
        ? e.json.error
        : e instanceof Error
          ? e.message
          : String(e),
    );
  };

  /** Safe server-backed launcher: VS Code / Cursor / Zed / OS file manager. */
  const handleOpenInApp = async (app: OpenInAppInput["app"]) => {
    const projectId = ws.activeThread?.projectId;
    if (!projectId) {
      ws.setError("This thread has no project to open.");
      return;
    }
    try {
      await api.openProjectInApp(projectId, app);
    } catch (e: unknown) {
      reportApiError(e);
    }
  };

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
    const payload = formatMessageWithAttachments(composer, attachments);
    if (!payload || !ws.activeThreadId) return;
    const prevComposer = composer;
    const prevAttachments = attachments;
    setComposer("");
    setAttachments([]);
    try {
      await api.sendMessage(ws.activeThreadId, payload);
      for (const att of prevAttachments) {
        if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
      }
      void ws.refreshAll();
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
      setComposer(prevComposer);
      setAttachments(prevAttachments);
    }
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
        <Timeline
          items={ws.timeline}
          recordsLength={ws.recordsLength}
          isRunning={ws.isRunning}
          onPermission={async (reqId, decision) => {
            if (ws.activeThreadId) await api.permission(ws.activeThreadId, reqId, decision);
          }}
          onForkThread={(upToSeq) => {
            if (ws.activeThreadId) void ws.forkThread(ws.activeThreadId, upToSeq);
          }}
          onAskAI={(prompt) => setComposer(prompt)}
        />
        <Composer
          value={composer}
          onChange={setComposer}
          onSend={() => void handleSend()}
          onStop={() => {
            if (ws.activeThreadId) void api.cancel(ws.activeThreadId).then(ws.refreshAll);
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
    insertComposerText: (text: string) => {
      setComposer((cur) => (cur.trim().length > 0 ? `${cur}\n\n${text}` : text));
    },
    hasActiveThread: ws.activeThreadId !== null,
    harnesses: ws.harnesses,
    secretBackend: ws.secretBackend,
    theme,
    onToggleTheme: toggleTheme,
    settingsNotice: ws.error,
    onDismissSettingsNotice: () => ws.setError(null),
    onSettingsChanged: ws.refreshAll,
    openSettings,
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
    ensureAllDiscovered: () => { void ws.ensureAllDiscovered(); },
    createParallelThread,
    activeModuleId,
    onError: (message) => ws.setError(message),
    // Browser recipes "Run in chat": append the prompt to the composer draft.
    onInsertComposerText: (text: string) => {
      setComposer((cur) => (cur.trim().length > 0 ? `${cur}\n\n${text}` : text));
    },
  };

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

  const navNode = activeModule?.hasThreadSidebar ? (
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
      onPatchThread={(id, patch) => void ws.patchThread(id, patch)}
      onDeleteThread={handleDeleteThread}
      onRegenerateTitle={(id) => void ws.regenerateThreadTitle(id)}
      theme={theme}
      onToggleTheme={toggleTheme}
      hideFooter
      width={activeLayout.navWidth}
    />
  ) : (
    activeModule?.renderNav?.(moduleContext) ?? null
  );

  const chatTopBar =
    activeModuleId === "chat" && ws.activeThread && !composingNew ? (
      <WorkspaceTopBar
        thread={ws.activeThread}
        project={ws.activeProject}
        rightPanelOpen={rightPanel.open}
        onToggleRightPanel={toggleRightPanel}
        onPatch={(patch) => void ws.patchActive(patch)}
        onRegenerate={() => void ws.regenerateThreadTitle(ws.activeThread!.id)}
        onDelete={() => void ws.deleteThread(ws.activeThread!.id)}
        onRenameCommit={(title) => void ws.patchActive({ title })}
        onOpenInApp={(app) => void handleOpenInApp(app)}
      />
    ) : null;

  const workspaceHeaderNode = (
    <>
      {errorBanner}
      {chatTopBar ?? activeModule?.workspaceHeader?.(moduleContext) ?? null}
    </>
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
  ) : null;

  const shell = (
    <FourColumnShell
      layout={activeLayout}
      onLayoutChange={handleShellLayoutChange}
      moduleColumn={
        <ActivityRail
          modules={visibleModules}
          hiddenModules={hiddenModules}
          activeModuleId={activeModuleId}
          onSelectModule={selectModule}
          badges={moduleBadges}
          showBadges={normalizedPrefs.showBadges}
          sidebarOpen={activeLayout.navOpen && hasModuleNav}
          onToggleSidebar={handleToggleSidebar}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenProviders={() => openSettings()}
          onCustomizeRail={() => setCustomizeOpen(true)}
        />
      }
      nav={navNode}
      navHeader={activeModule?.hasThreadSidebar ? undefined : activeModule?.navHeader?.(moduleContext)}
      navFooter={activeModule?.navFooter?.(moduleContext)}
      workspace={workspaceNode}
      workspaceHeader={workspaceHeaderNode}
      workspaceFooter={activeModule?.workspaceFooter?.(moduleContext)}
      subActions={subActionsNode}
      subActionsHeader={activeModule?.subActionsHeader?.(moduleContext)}
      subActionsFooter={activeModule?.subActionsFooter?.(moduleContext)}
    />
  );

  return (
    <div className="flex h-full bg-[var(--canvas)] text-[var(--foreground)]">
      <FolderBrowserDialog
        open={browseOpen}
        onClose={() => setBrowseOpen(false)}
        title="Add Project"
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
      {activeModule?.wrapSlots ? activeModule.wrapSlots(shell, moduleContext) : shell}
    </div>
  );
}
