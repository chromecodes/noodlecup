import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Folder, GitBranch, Inbox, Plus, Search } from "lucide-react";
import type { PermissionMode, ProfileDiscovery, ProfileRecord, ProjectGitBranches, ProjectRecord } from "@noodlecup/domain";
import { api } from "../api.js";
import type { DraftAttachment } from "../lib/attachments.js";
import { cn } from "../lib/cn.js";
import { compactPath, filterProjects } from "../lib/projects.js";
import { BrandMark } from "./BrandMark.js";
import { Composer } from "./Composer.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";

/** Draft configuration for a not-yet-created thread; owned by the App. */
export interface NewThreadDraft {
  /** `null` starts a projectless thread in an isolated scratch cwd. */
  projectId: string | null;
  branchName: string | null;
  permissionMode: PermissionMode;
  profileId: string;
  model: string;
  effort: string | null;
}

export interface NewThreadViewProps {
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  draft: NewThreadDraft;
  onDraftChange: (patch: Partial<NewThreadDraft>) => void;
  /** Lazy discovery across profiles when the model selector opens. */
  onOpenModelSelector: () => void;
  /** Opens the device folder browser to add a project. */
  onBrowseFolder: () => void;
  /**
   * Sends the first message: creates the thread, posts the message, selects
   * it. Resolves `true` on success (the view then clears its input); `false`
   * keeps the typed draft intact so nothing is lost on failure.
   */
  onSend: (message: { text: string; attachments: DraftAttachment[] }) => Promise<boolean>;
}

const pillClass =
  "inline-flex h-8 min-w-0 max-w-[260px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 text-xs font-medium text-[var(--foreground)] outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

/**
 * BB-style fresh start page shown for `+ New Thread` and whenever no thread
 * is active: centered brand + heading, the shared `<Composer>`, and a compact
 * Project / Git branch / permission strip directly below the chatbar. No
 * thread row exists until the user hits Send.
 */
export function NewThreadView({
  projects,
  profiles,
  discoveries,
  discoverLoading,
  draft,
  onDraftChange,
  onOpenModelSelector,
  onBrowseFolder,
  onSend,
}: NewThreadViewProps) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [sending, setSending] = useState(false);

  const [projectOpen, setProjectOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const projectSearchRef = useRef<HTMLInputElement>(null);

  const [branches, setBranches] = useState<ProjectGitBranches | null>(null);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState("");
  const branchSearchRef = useRef<HTMLInputElement>(null);

  const selectedProject = draft.projectId ? projects.find((p) => p.id === draft.projectId) ?? null : null;
  const filteredProjects = useMemo(() => filterProjects(projects, projectQuery), [projects, projectQuery]);

  // Load local branches whenever a project is selected; non-git roots simply
  // hide the branch selector (`isGitRepo: false`).
  useEffect(() => {
    if (!draft.projectId) {
      setBranches(null);
      return;
    }
    let cancelled = false;
    setBranches(null);
    void api
      .projectBranches(draft.projectId)
      .then((info) => { if (!cancelled) setBranches(info); })
      .catch(() => { if (!cancelled) setBranches(null); });
    return () => { cancelled = true; };
  }, [draft.projectId]);

  const filteredBranches = useMemo(() => {
    if (!branches) return [];
    const q = branchQuery.trim().toLowerCase();
    return q ? branches.branches.filter((b) => b.toLowerCase().includes(q)) : branches.branches;
  }, [branches, branchQuery]);

  const canSend = (text.trim().length > 0 || attachments.length > 0) && !sending;

  const handleSend = async () => {
    if (!canSend) return;
    setSending(true);
    const ok = await onSend({ text, attachments });
    setSending(false);
    if (ok) {
      for (const att of attachments) {
        if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
      }
      setText("");
      setAttachments([]);
    }
  };

  const pickProject = (id: string | null) => {
    onDraftChange({ projectId: id });
    setProjectOpen(false);
    setProjectQuery("");
  };

  const pickBranch = (branch: string) => {
    onDraftChange({ branchName: branch });
    setBranchOpen(false);
    setBranchQuery("");
  };

  const branchLabel = branches
    ? draft.branchName ?? branches.currentBranch ?? (branches.detached ? "detached HEAD" : "—")
    : "…";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10">
        {/* Brand mark + calm heading */}
        <div className="mb-6 flex flex-col items-center gap-1.5 text-center">
          <div className="flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--foreground)]">
            <BrandMark className="h-5 w-5 text-[var(--primary)]" />
            <span>Noodlecup</span>
          </div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--muted-foreground)]">
            What are we working on?
          </h1>
        </div>

        {/* The shared composer: + menu, model selector, voice, send */}
        <Composer
          value={text}
          onChange={setText}
          onSend={() => void handleSend()}
          onStop={() => { /* thread creation has no running turn to kill */ }}
          isRunning={sending}
          model={draft.model}
          profiles={profiles}
          activeProfileId={draft.profileId || null}
          discoveries={discoveries}
          discoverLoading={discoverLoading}
          effort={draft.effort}
          onOpenModelSelector={onOpenModelSelector}
          onSelectModel={({ profileId, model, effort }) => onDraftChange({ profileId, model, effort })}
          onEffortChange={(effort) => onDraftChange({ effort })}
          attachments={attachments}
          onAttachmentsChange={setAttachments}
        />

        {/* Compact selector strip directly below the chatbar */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {/* Project selector */}
          <Popover
            open={projectOpen}
            onOpenChange={(next) => {
              setProjectOpen(next);
              if (!next) setProjectQuery("");
            }}
          >
            <PopoverTrigger
              className={cn(pillClass, projectOpen && "border-[var(--ring)] bg-[var(--state-hover)]")}
              aria-label="Select project for the new thread"
              title={selectedProject ? selectedProject.rootPath : "Start a projectless thread"}
            >
              {selectedProject ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              ) : (
                <Inbox className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              )}
              <span className="min-w-0 truncate">{selectedProject ? selectedProject.name : "No project"}</span>
              {selectedProject ? (
                <span className="hidden max-w-[150px] truncate text-[11px] font-normal text-[var(--subtle-foreground)] sm:inline">
                  {compactPath(selectedProject.rootPath)}
                </span>
              ) : null}
              <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)] transition-transform", projectOpen && "rotate-180")} />
            </PopoverTrigger>
            <PopoverContent side="bottom" align="start" initialFocus={projectSearchRef} className="w-[290px] p-1">
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                <input
                  ref={projectSearchRef}
                  type="text"
                  value={projectQuery}
                  onChange={(e) => setProjectQuery(e.target.value)}
                  placeholder="Search projects…"
                  aria-label="Search projects"
                  className="w-full bg-transparent text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
                />
              </div>

              <div className="mt-1 max-h-[240px] overflow-y-auto py-0.5">
                <button
                  type="button"
                  onClick={() => pickProject(null)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition",
                    draft.projectId === null
                      ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  <Inbox className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">No project</span>
                    <span className="block truncate text-[11px] text-[var(--subtle-foreground)]">Standalone thread in an isolated scratch folder</span>
                  </span>
                  {draft.projectId === null ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" /> : null}
                </button>

                {filteredProjects.map((p) => {
                  const isSelected = p.id === draft.projectId;
                  return (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => pickProject(p.id)}
                      title={p.rootPath}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition",
                        isSelected ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                      )}
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-[var(--foreground)]">{p.name}</span>
                        <span className="block truncate text-[11px] text-[var(--muted-foreground)]">{compactPath(p.rootPath)}</span>
                      </span>
                      {isSelected ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" /> : null}
                    </button>
                  );
                })}
                {filteredProjects.length === 0 ? (
                  <div className="px-2 py-3 text-center text-xs text-[var(--subtle-foreground)]">
                    {projectQuery.trim() ? `No projects match “${projectQuery.trim()}”.` : "No projects yet."}
                  </div>
                ) : null}
              </div>

              <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setProjectOpen(false);
                    onBrowseFolder();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>Browse Folder…</span>
                </button>
              </div>
            </PopoverContent>
          </Popover>

          {/* Git branch selector — only for git-backed projects */}
          {branches?.isGitRepo ? (
            <Popover
              open={branchOpen}
              onOpenChange={(next) => {
                setBranchOpen(next);
                if (!next) setBranchQuery("");
              }}
            >
              <PopoverTrigger
                className={cn(pillClass, branchOpen && "border-[var(--ring)] bg-[var(--state-hover)]")}
                aria-label="Select git branch for the new thread"
                title={branches.currentBranch ? `Current branch: ${branches.currentBranch}` : "No current branch"}
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                <span className="min-w-0 truncate">{branchLabel}</span>
                <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)] transition-transform", branchOpen && "rotate-180")} />
              </PopoverTrigger>
              <PopoverContent side="bottom" align="start" initialFocus={branchSearchRef} className="w-[250px] p-1">
                <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                  <input
                    ref={branchSearchRef}
                    type="text"
                    value={branchQuery}
                    onChange={(e) => setBranchQuery(e.target.value)}
                    placeholder="Search branches…"
                    aria-label="Search branches"
                    className="w-full bg-transparent text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
                  />
                </div>

                <div className="mt-1 max-h-[240px] overflow-y-auto py-0.5">
                  {filteredBranches.map((branch) => {
                    const isCurrent = branches.currentBranch !== null && branch === branches.currentBranch;
                    const isSelected = draft.branchName === branch;
                    return (
                      <button
                        type="button"
                        key={branch}
                        onClick={() => pickBranch(branch)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition",
                          isSelected || isCurrent
                            ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                            : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                        )}
                      >
                        <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                        <span className="min-w-0 flex-1 truncate">{branch}</span>
                        {isCurrent ? (
                          <span className="shrink-0 rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                            current
                          </span>
                        ) : null}
                        {isSelected || isCurrent ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" /> : null}
                      </button>
                    );
                  })}
                  {filteredBranches.length === 0 ? (
                    <div className="px-2 py-3 text-center text-xs text-[var(--subtle-foreground)]">
                      {branchQuery.trim() ? `No branches match “${branchQuery.trim()}”.` : "No local branches."}
                    </div>
                  ) : null}
                </div>

                <div className="border-t border-[var(--border-hairline)] px-2 py-1.5 text-[10.5px] text-[var(--subtle-foreground)]">
                  {branches.detached
                    ? "HEAD is detached — picking a branch checks it out."
                    : "Switching branches requires a clean working tree."}
                </div>
              </PopoverContent>
            </Popover>
          ) : null}

          {/* Permission mode: Ask | Auto */}
          <div
            className="ml-auto inline-flex shrink-0 items-center rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-0.5"
            role="group"
            aria-label="Permission mode for the new thread"
          >
            {(["prompt", "auto"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onDraftChange({ permissionMode: mode })}
                aria-pressed={draft.permissionMode === mode}
                title={mode === "prompt" ? "Ask before running tools or commands" : "Run tools and commands automatically"}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition",
                  draft.permissionMode === mode
                    ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                {mode === "prompt" ? "Ask" : "Auto"}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
