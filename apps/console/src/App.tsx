import { useEffect, useState } from "react";
import { AlertTriangle, SlidersHorizontal, X } from "lucide-react";
import type { ProjectGitInfo, ThreadStats } from "@noodlecup/domain";
import { api } from "./api.js";
import { BrandMark } from "./components/BrandMark.js";
import { Composer } from "./components/Composer.js";
import { ComposerStatusBar } from "./components/ComposerStatusBar.js";
import { ContextMeter } from "./components/ContextMeter.js";
import { FolderBrowserDialog } from "./components/FolderBrowserDialog.js";
import { ManageProjectsDialog } from "./components/ManageProjectsDialog.js";
import { NewThreadView, type NewThreadDraft } from "./components/NewThreadView.js";
import { ProvidersView } from "./components/ProvidersView.js";
import { Sidebar } from "./components/Sidebar.js";
import { Timeline } from "./components/Timeline.js";
import { Button } from "./components/ui/button.js";
import { formatMessageWithAttachments, type DraftAttachment } from "./lib/attachments.js";
import { deriveThreadTitle } from "./lib/format.js";
import {
  readExpandThoughtsPref,
  readThemePref,
  writeExpandThoughtsPref,
  writeThemePref,
  type ThemeMode,
} from "./lib/prefs.js";
import { readSelectedProjectPref, writeSelectedProjectPref } from "./lib/projects.js";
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
  const [expandThoughts, setExpandThoughts] = useState<boolean>(readExpandThoughtsPref);
  const [view, setView] = useState<"chat" | "providers">("chat");
  const [collapsed, setCollapsed] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [gitInfo, setGitInfo] = useState<ProjectGitInfo | null>(null);
  const [threadStats, setThreadStats] = useState<ThreadStats | null>(null);

  // Fresh new-thread start page: draft configuration only exists in memory —
  // no thread row is created until the user hits Send.
  const [composingNew, setComposingNew] = useState(false);
  const [draft, setDraft] = useState<NewThreadDraft>(initialDraft);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    writeThemePref(theme);
  }, [theme]);

  useEffect(() => {
    writeExpandThoughtsPref(expandThoughts);
  }, [expandThoughts]);

  // Fall back to "No project" when the drafted project no longer exists.
  useEffect(() => {
    if (draft.projectId !== null && ws.projects.length > 0 && !ws.projects.some((p) => p.id === draft.projectId)) {
      setDraft((cur) => ({ ...cur, projectId: null, branchName: null }));
      writeSelectedProjectPref(null);
    }
  }, [ws.projects, draft.projectId]);

  const toggleTheme = () => setTheme((m) => (m === "dark" ? "light" : "dark"));

  // Live git branch for the active thread's project (status bar).
  const activeProjectId = ws.activeThread?.projectId ?? null;
  useEffect(() => {
    if (!activeProjectId) {
      setGitInfo(null);
      return;
    }
    let cancelled = false;
    api
      .projectGit(activeProjectId)
      .then((info) => { if (!cancelled) setGitInfo(info); })
      .catch(() => { if (!cancelled) setGitInfo(null); });
    return () => { cancelled = true; };
  }, [activeProjectId]);

  // Honest token/cost stats for the active thread (status bar).
  const statsThreadId = ws.activeThreadId;
  useEffect(() => {
    if (!statsThreadId) {
      setThreadStats(null);
      return;
    }
    let cancelled = false;
    api
      .threadStats(statsThreadId)
      .then((s) => { if (!cancelled) setThreadStats(s); })
      .catch(() => { if (!cancelled) setThreadStats(null); });
    return () => { cancelled = true; };
  }, [statsThreadId]);

  /** Opens the fresh start page (optionally pre-selected to a project). */
  const startNewThread = (projectId?: string | null) => {
    const profile = ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      setView("providers");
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
    setView("chat");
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
      setView("providers");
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
      return true;
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  const handleSelectThread = (id: string) => {
    setComposingNew(false);
    ws.setActiveThreadId(id);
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

  if (view === "providers") {
    return (
      <ProvidersView
        harnesses={ws.harnesses}
        profiles={ws.profiles}
        secretBackend={ws.secretBackend}
        notice={ws.error}
        onDismissNotice={() => ws.setError(null)}
        onBack={() => setView("chat")}
        onChanged={ws.refreshAll}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  return (
    <div className="flex h-full bg-[var(--canvas)] text-[var(--foreground)]">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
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
        onOpenProviders={() => setView("providers")}
        onPatchThread={(id, patch) => void ws.patchThread(id, patch)}
        onDeleteThread={(id) => void ws.deleteThread(id)}
        onRegenerateTitle={(id) => void ws.regenerateThreadTitle(id)}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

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

      <main className="flex min-w-0 flex-1 flex-col bg-[var(--background)]">
        {ws.error ? (
          <div className="flex items-center gap-2 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-4 py-1.5 text-xs text-[var(--destructive-text)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="flex-1">{ws.error}</span>
            <button type="button" className="cursor-pointer rounded p-0.5 hover:bg-[var(--state-hover)]" onClick={() => ws.setError(null)} aria-label="Dismiss error">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {ws.activeThread && !composingNew ? (
          <>
            <Timeline
              items={ws.timeline}
              recordsLength={ws.recordsLength}
              expandThoughts={expandThoughts}
              onPermission={async (reqId, decision) => {
                if (ws.activeThreadId) await api.permission(ws.activeThreadId, reqId, decision);
              }}
            />
            <div className="border-t border-[var(--border-hairline)] bg-[var(--canvas)]">
              <div className="mx-auto flex max-w-3xl justify-end px-4 pt-1.5">
                <ContextMeter
                  threadId={ws.activeThread.id}
                  context={ws.threadContext}
                  capabilities={ws.activeCapabilities}
                  isRunning={ws.isRunning}
                  onRefresh={() => void ws.refreshThreadContext(ws.activeThread!.id)}
                  onError={(m) => ws.setError(m)}
                />
              </div>
            </div>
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
              gitInfo={gitInfo}
              stats={threadStats}
              wsState={ws.wsState}
              expandThoughts={expandThoughts}
              onToggleExpandThoughts={() => setExpandThoughts((v) => !v)}
              onPatch={(patch) => void ws.patchActive(patch)}
            />
          </>
        ) : ws.profiles.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-[var(--muted-foreground)]">
            <div className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]">
              <BrandMark className="h-5 w-5 text-[var(--primary)]" />
              <span>Noodlecup</span>
            </div>
            <p className="text-sm">Add a provider account or API key first to get started.</p>
            <Button variant="default" size="lg" onClick={() => setView("providers")}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Providers &amp; Accounts</span>
            </Button>
          </div>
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
        )}
      </main>
    </div>
  );
}
