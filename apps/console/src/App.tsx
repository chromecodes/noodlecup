import { useEffect, useState } from "react";
import { AlertTriangle, FolderSearch, Plus, SlidersHorizontal, X } from "lucide-react";
import type { ProjectGitInfo, ThreadStats } from "@noodlecup/domain";
import { api } from "./api.js";
import { BrandMark } from "./components/BrandMark.js";
import { Composer } from "./components/Composer.js";
import { ComposerStatusBar } from "./components/ComposerStatusBar.js";
import { FolderBrowserDialog } from "./components/FolderBrowserDialog.js";
import { ManageProjectsDialog } from "./components/ManageProjectsDialog.js";
import { ProvidersView } from "./components/ProvidersView.js";
import { Sidebar } from "./components/Sidebar.js";
import { Timeline } from "./components/Timeline.js";
import { Button } from "./components/ui/button.js";
import { formatMessageWithAttachments, type DraftAttachment } from "./lib/attachments.js";
import {
  readExpandThoughtsPref,
  readThemePref,
  writeExpandThoughtsPref,
  writeThemePref,
  type ThemeMode,
} from "./lib/prefs.js";
import { readSelectedProjectPref, writeSelectedProjectPref } from "./lib/projects.js";
import { useWorkspace } from "./state/useWorkspace.js";

export function App() {
  const ws = useWorkspace();
  const [theme, setTheme] = useState<ThemeMode>(readThemePref);
  const [expandThoughts, setExpandThoughts] = useState<boolean>(readExpandThoughtsPref);
  const [view, setView] = useState<"chat" | "providers">("chat");
  const [collapsed, setCollapsed] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(readSelectedProjectPref);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [gitInfo, setGitInfo] = useState<ProjectGitInfo | null>(null);
  const [threadStats, setThreadStats] = useState<ThreadStats | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    writeThemePref(theme);
  }, [theme]);

  useEffect(() => {
    writeExpandThoughtsPref(expandThoughts);
  }, [expandThoughts]);

  // Fall back to "All Projects" when the persisted project no longer exists.
  useEffect(() => {
    if (selectedProjectId !== null && ws.projects.length > 0 && !ws.projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(null);
      writeSelectedProjectPref(null);
    }
  }, [ws.projects, selectedProjectId]);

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

  const handleNewThread = async () => {
    const profile = ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (!profile) {
      ws.setError("Add a provider profile first to start a thread.");
      setView("providers");
      return;
    }
    const project =
      (selectedProjectId ? ws.projects.find((p) => p.id === selectedProjectId) : undefined) ??
      (ws.activeThread ? ws.projects.find((p) => p.id === ws.activeThread?.projectId) : undefined) ??
      ws.projects[0];
    if (!project) {
      // No project yet: go straight to the device folder browser — no raw path prompt.
      setCollapsed(false);
      setBrowseOpen(true);
      return;
    }
    try {
      ws.setError(null);
      await ws.createAndSelectThread(project.id, profile.id);
      setView("chat");
    } catch (e: unknown) {
      ws.setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSelectProject = (id: string | null) => {
    setSelectedProjectId(id);
    writeSelectedProjectPref(id);
  };

  const handleDeleteProject = (id: string) => {
    if (id === selectedProjectId) handleSelectProject(null);
    void api.deleteProject(id).then(ws.refreshAll);
  };

  const handleCreateProject = async (name: string, rootPath: string) => {
    const created = await api.createProject({ name, rootPath });
    ws.setError(null);
    await ws.refreshAll();
    const readyProfile = ws.profiles.find((p) => p.status === "ready") ?? ws.profiles[0];
    if (readyProfile && ws.threads.length === 0) {
      await ws.createAndSelectThread(created.id, readyProfile.id);
      setView("chat");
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
        onSelectThread={ws.setActiveThreadId}
        onNewThread={() => void handleNewThread()}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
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

        {ws.activeThread ? (
          <>
            <Timeline
              items={ws.timeline}
              recordsLength={ws.recordsLength}
              expandThoughts={expandThoughts}
              onPermission={async (reqId, decision) => {
                if (ws.activeThreadId) await api.permission(ws.activeThreadId, reqId, decision);
              }}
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
              gitInfo={gitInfo}
              stats={threadStats}
              wsState={ws.wsState}
              expandThoughts={expandThoughts}
              onToggleExpandThoughts={() => setExpandThoughts((v) => !v)}
              onPatch={(patch) => void ws.patchActive(patch)}
            />
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-[var(--muted-foreground)]">
            <div className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]">
              <BrandMark className="h-5 w-5 text-[var(--primary)]" />
              <span>Noodlecup</span>
            </div>
            {ws.profiles.length === 0 ? (
              <>
                <p className="text-sm">Add a provider account or API key first to get started.</p>
                <Button variant="default" size="lg" onClick={() => setView("providers")}>
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Providers &amp; Accounts</span>
                </Button>
              </>
            ) : ws.projects.length === 0 ? (
              <>
                <p className="text-sm text-[var(--foreground)]">
                  Your profile is ready ({ws.profiles.find((p) => p.status === "ready")?.name ?? ws.profiles[0]?.name}). Browse your device to add a project folder and start chatting:
                </p>
                <Button variant="default" size="lg" onClick={() => setBrowseOpen(true)}>
                  <FolderSearch className="h-4 w-4" />
                  <span>Browse Folder…</span>
                </Button>
                <button type="button" className="cursor-pointer text-xs text-[var(--muted-foreground)] underline underline-offset-2 hover:text-[var(--foreground)]" onClick={() => setView("providers")}>
                  Manage Providers &amp; Accounts
                </button>
              </>
            ) : (
              <>
                <p className="text-sm">Select a thread or start a new one.</p>
                <Button variant="secondary" size="lg" onClick={() => void handleNewThread()}>
                  <Plus className="h-4 w-4" />
                  <span>New Thread</span>
                </Button>
                <button type="button" className="cursor-pointer text-xs underline underline-offset-2 hover:text-[var(--foreground)]" onClick={() => setView("providers")}>
                  Providers &amp; Accounts
                </button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
