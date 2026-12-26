import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Eye,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { GitDiffFile, ProfileRecord, ProjectGitDiff } from "@noodlecup/domain";
import { api, ApiError, isMissingEndpoint } from "../../api.js";
import { cn } from "../../lib/cn.js";
import {
  formatDiffAnnotationsPrompt,
  formatReviewDiffPrompt,
  parseHunkLines,
  type DiffAnnotation,
  type DiffSide,
  type ParsedDiffLine,
} from "../../lib/diffAnnotations.js";
import { buildOpenInPayload } from "../../lib/fileLinks.js";
import type { PrWatchRecord, PrWatchUntilState } from "../../lib/phaseT9Types.js";
import { FileReferenceText, type OpenInAppHandler } from "../FileReferenceLink.js";
import { CopyButton } from "../CopyButton.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Input, Textarea } from "../ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

/** Surface a server error's own message (never the raw fetch wrapper). */
function errText(e: unknown): string {
  return e instanceof ApiError && typeof e.json?.error === "string"
    ? e.json.error
    : e instanceof Error
      ? e.message
      : String(e);
}

const WATCH_UNTIL_OPTIONS = [
  { value: "checks", label: "Until checks finish" },
  { value: "merged", label: "Until merged" },
] as const satisfies ReadonlyArray<{ value: PrWatchUntilState; label: string }>;

const STATUS_STYLE: Record<GitDiffFile["status"], string> = {
  modified: "border-[var(--surface-warning-border)] bg-[var(--surface-warning)] text-[var(--warning-text)]",
  added: "border-[color-mix(in_oklch,var(--success)_35%,transparent)] bg-[color-mix(in_oklch,var(--success)_10%,transparent)] text-[var(--success)]",
  deleted: "border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] text-[var(--destructive-text)]",
  renamed: "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--primary)]",
  untracked: "border-[var(--border-hairline)] bg-[var(--surface-recessed)] text-[var(--muted-foreground)]",
};

const STATUS_LABEL: Record<GitDiffFile["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};

/** One diff line tinted by kind with optional inline comment trigger — OKLCH tokens only. */
function DiffLine({
  filePath,
  parsed,
  lineAnnotations,
  draftOpen,
  onOpenDraft,
  onAddAnnotation,
  onDeleteAnnotation,
  onCancelDraft,
  onOpenFileReference,
}: {
  filePath: string;
  parsed: ParsedDiffLine;
  lineAnnotations: DiffAnnotation[];
  draftOpen: boolean;
  onOpenDraft: () => void;
  onAddAnnotation: (line: number, side: DiffSide, text: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onCancelDraft: () => void;
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [draft, setDraft] = useState("");
  const line = parsed.raw;
  const side: DiffSide = parsed.kind === "del" ? "old" : "new";
  const lineNum = parsed.kind === "del" ? parsed.oldLine : parsed.newLine;
  const cls =
    parsed.kind === "add"
      ? "bg-[color-mix(in_oklch,var(--success)_10%,transparent)] text-[var(--success)]"
      : parsed.kind === "del"
        ? "bg-[color-mix(in_oklch,var(--destructive)_10%,transparent)] text-[var(--destructive-text)]"
        : parsed.kind === "hunk"
          ? "text-[var(--primary)]"
          : parsed.kind === "meta"
            ? "text-[var(--muted-foreground)]"
            : "text-[var(--readback-foreground)]";

  const commitDraft = () => {
    if (!draft.trim() || lineNum === null) return;
    onAddAnnotation(lineNum, side, draft.trim());
    setDraft("");
    onCancelDraft();
  };

  return (
    <div>
      <div className={cn("group flex items-start gap-1 px-1.5", cls)}>
        {parsed.annotatable && lineNum !== null ? (
          <button
            type="button"
            onClick={onOpenDraft}
            aria-label={`Comment on ${filePath}:${lineNum}`}
            title={`Add comment on line ${lineNum}`}
            className="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 transition hover:bg-[var(--state-hover)] group-hover:opacity-100 focus:opacity-100"
          >
            <Plus className="h-2.5 w-2.5 text-[var(--primary)]" aria-hidden="true" />
          </button>
        ) : (
          <span className="inline-block h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="w-7 shrink-0 select-none text-right text-[10px] text-[var(--subtle-foreground)]">
          {lineNum ?? ""}
        </span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
          {line.length > 0 ? (
            <FileReferenceText text={line} {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})} />
          ) : (
            "\u00a0"
          )}
        </span>
      </div>

      {lineAnnotations.map((a) => (
        <div
          key={a.id}
          className="mx-2 my-1 flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-2 py-1 text-[11px] font-sans text-[var(--foreground)]"
        >
          <MessageSquarePlus className="mt-0.5 h-3 w-3 shrink-0 text-[var(--primary)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{a.text}</span>
          <button
            type="button"
            onClick={() => onDeleteAnnotation(a.id)}
            aria-label="Delete diff comment"
            className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ))}

      {draftOpen && lineNum !== null ? (
        <div className="mx-2 my-1 space-y-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--background)] p-2 font-sans">
          <Textarea
            rows={2}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                commitDraft();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancelDraft();
              }
            }}
            placeholder={`Comment on ${filePath}:${lineNum}…`}
            className="w-full text-xs"
          />
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={onCancelDraft}>
              Cancel
            </Button>
            <Button variant="default" size="sm" className="h-6 px-2 text-[11px]" disabled={!draft.trim()} onClick={commitDraft}>
              Add
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FileRow({
  file,
  writeEnabled,
  busy,
  annotations,
  onAddAnnotation,
  onDeleteAnnotation,
  onStage,
  onUnstage,
  onOpenFileReference,
}: {
  file: GitDiffFile;
  writeEnabled: boolean;
  busy: boolean;
  annotations: DiffAnnotation[];
  onAddAnnotation: (path: string, line: number, side: DiffSide, text: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onStage: (path: string) => void;
  onUnstage: (path: string) => void;
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [open, setOpen] = useState(false);
  const [activeDraftKey, setActiveDraftKey] = useState<string | null>(null);
  const parsedLines = useMemo(() => parseHunkLines(file.patch), [file.patch]);
  const fileAnnotationCount = annotations.filter((a) => a.path === file.path).length;
  return (
    <div className="border-b border-[var(--border-hairline)] last:border-b-0">
      <div className="flex w-full items-center gap-2 px-2.5 py-1.5 transition hover:bg-[var(--state-hover)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          aria-expanded={open}
        >
          <span
            className={cn(
              "flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[9px] font-bold",
              STATUS_STYLE[file.status],
            )}
            title={file.status + (file.staged ? " (staged)" : "")}
          >
            {STATUS_LABEL[file.status]}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={file.path}>
            <FileReferenceText text={file.path} {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})} />
          </span>
          {fileAnnotationCount > 0 ? (
            <span className="shrink-0 rounded bg-[var(--surface-selected)] px-1 py-px text-[9.5px] font-medium text-[var(--primary)]">
              {fileAnnotationCount} note{fileAnnotationCount === 1 ? "" : "s"}
            </span>
          ) : null}
          {file.additions > 0 ? <span className="shrink-0 text-[10px] text-[var(--success)]">+{file.additions}</span> : null}
          {file.deletions > 0 ? <span className="shrink-0 text-[10px] text-[var(--destructive-text)]">−{file.deletions}</span> : null}
        </button>
        {writeEnabled ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => (file.staged ? onUnstage(file.path) : onStage(file.path))}
            className={cn(
              "shrink-0 cursor-pointer rounded border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
              file.staged
                ? "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                : "text-[var(--primary)] hover:bg-[var(--state-hover)]",
            )}
            title={file.staged ? "Unstage this file" : "Stage this file"}
          >
            {file.staged ? "Unstage" : "Stage"}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--surface-recessed)] py-1 font-mono text-[11px] leading-[1.5]">
          {parsedLines.length > 0 ? (
            parsedLines.map((parsed, i) => {
              const side: DiffSide = parsed.kind === "del" ? "old" : "new";
              const lineNum = parsed.kind === "del" ? parsed.oldLine : parsed.newLine;
              const draftKey = `${i}`;
              const matching =
                parsed.annotatable && lineNum !== null
                  ? annotations.filter((a) => a.path === file.path && a.side === side && a.line === lineNum)
                  : [];
              return (
                <DiffLine
                  key={draftKey}
                  filePath={file.path}
                  parsed={parsed}
                  lineAnnotations={matching}
                  draftOpen={activeDraftKey === draftKey}
                  onOpenDraft={() => setActiveDraftKey(draftKey)}
                  onCancelDraft={() => setActiveDraftKey(null)}
                  onAddAnnotation={(line, s, text) => onAddAnnotation(file.path, line, s, text)}
                  onDeleteAnnotation={onDeleteAnnotation}
                  {...(onOpenFileReference ? { onOpenFileReference } : {})}
                />
              );
            })
          ) : (
            <div className="px-2 py-1 text-[var(--subtle-foreground)]">No patch text (dropped by the size cap).</div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Live server-backed diff viewer + write actions for one project (blueprint
 * §4.5): changed file list with `+`/`-` counts and status badges, expandable
 * tinted patch view, per-file & bulk Stage/Unstage, a commit box, and a plain
 * Push button (never `--force`). Write controls hide themselves with a quiet
 * note when the server answers 404/501 (Track A not merged yet), and the tab
 * re-fetches automatically when the WS emits `git_diff_changed`.
 */
export function GitDiffTab({
  projectId,
  threadId = null,
  profiles = [],
  activeProfileId = null,
  onInsertComposerText,
  onError,
  refreshTick = 0,
}: {
  projectId: string | null;
  /** Active thread — PR watches wake this thread on state transitions. */
  threadId?: string | null;
  profiles?: ProfileRecord[];
  activeProfileId?: string | null;
  onInsertComposerText?: (text: string) => void;
  onError?: (message: string) => void;
  /** Bumped by the shell whenever the WS broadcasts `git_diff_changed`. */
  refreshTick?: number;
}) {
  const [diff, setDiff] = useState<ProjectGitDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastOutput, setLastOutput] = useState<string | null>(null);
  /** Set once the server answers 404/501 to a write — controls hide quietly. */
  const [writeUnsupported, setWriteUnsupported] = useState(false);
  const [annotations, setAnnotations] = useState<DiffAnnotation[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  // ---- Phase T9.3: PR Watch push wakeups ----
  const [watches, setWatches] = useState<PrWatchRecord[] | null>(null);
  const [watchOpen, setWatchOpen] = useState(false);
  const [watchRepo, setWatchRepo] = useState("");
  const [watchNumber, setWatchNumber] = useState("");
  const [watchUntil, setWatchUntil] = useState<PrWatchUntilState>("checks");
  const [watchBusy, setWatchBusy] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);

  const loadWatches = useCallback(async () => {
    try {
      const res = await api.listPrWatches();
      setWatches(res.ok ? res.data : null);
    } catch {
      setWatches(null);
    }
  }, []);

  useEffect(() => {
    void loadWatches();
  }, [loadWatches]);

  const projectWatches = useMemo(
    () => (watches ?? []).filter((w) => (projectId === null ? true : w.projectId === projectId)),
    [watches, projectId],
  );
  const activeWatches = projectWatches.filter((w) => w.status === "watching");

  const handleWatch = async () => {
    const repository = watchRepo.trim();
    const prNumber = Number(watchNumber.trim());
    if (!repository || !Number.isInteger(prNumber) || prNumber < 1) {
      setWatchError("Repository (owner/repo) and a valid PR number are required.");
      return;
    }
    setWatchBusy(true);
    setWatchError(null);
    try {
      await api.createPrWatch({
        projectId,
        threadId,
        repository,
        prNumber,
        untilState: watchUntil,
      });
      setWatchRepo("");
      setWatchNumber("");
      await loadWatches();
    } catch (e) {
      setWatchError(errText(e));
    } finally {
      setWatchBusy(false);
    }
  };

  const handleWatchAction = async (id: string, action: "check" | "unwatch") => {
    setWatchBusy(true);
    setWatchError(null);
    try {
      if (action === "check") await api.checkPrWatchNow(id);
      else await api.deletePrWatch(id);
      await loadWatches();
    } catch (e) {
      setWatchError(errText(e));
    } finally {
      setWatchBusy(false);
    }
  };

  /** D1: open a `file:line` reference from the diff in an IDE. */
  const handleOpenFileReference: OpenInAppHandler = async (app, ref) => {
    if (!projectId) return;
    try {
      await api.openProjectInPath(projectId, buildOpenInPayload(ref, app));
    } catch (e) {
      if (isMissingEndpoint(e)) {
        try {
          await api.openProjectInApp(projectId, app);
        } catch (e2) {
          onError?.(errText(e2));
        }
      } else {
        onError?.(errText(e));
      }
    }
  };
  const alternateProfile =
    profiles.find((p) => p.id !== activeProfileId)?.id ?? profiles[0]?.id ?? "";
  const [reviewProfileId, setReviewProfileId] = useState<string>(alternateProfile);

  useEffect(() => {
    if (!reviewProfileId && alternateProfile) setReviewProfileId(alternateProfile);
  }, [alternateProfile, reviewProfileId]);

  const addAnnotation = useCallback((path: string, line: number, side: DiffSide, text: string) => {
    setAnnotations((prev) => [
      ...prev,
      { id: `da-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, path, line, side, text },
    ]);
  }, []);

  const deleteAnnotation = useCallback((id: string) => {
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const sendAnnotationsToChat = useCallback(() => {
    const prompt = formatDiffAnnotationsPrompt(annotations);
    if (!prompt || !onInsertComposerText) return;
    onInsertComposerText(prompt);
    setAnnotations([]);
  }, [annotations, onInsertComposerText]);

  const dispatchReview = useCallback(async () => {
    if (!projectId || !diff || !reviewProfileId) return;
    setReviewing(true);
    setActionError(null);
    try {
      const prompt = formatReviewDiffPrompt(diff);
      const thread = await api.createThread({
        projectId,
        profileId: reviewProfileId,
        title: `Diff review${diff.branch ? ` (${diff.branch})` : ""}`,
        permissionMode: "prompt",
      });
      await api.sendMessage(thread.id, prompt);
      const profileName = profiles.find((p) => p.id === reviewProfileId)?.name ?? "reviewer";
      setLastOutput(`Read-only review dispatched to ${profileName}`);
      setReviewOpen(false);
    } catch (e: unknown) {
      setActionError(
        e instanceof ApiError && typeof e.json?.error === "string"
          ? e.json.error
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setReviewing(false);
    }
  }, [projectId, diff, reviewProfileId, profiles]);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      setDiff(await api.projectGitDiff(projectId));
    } catch (e: unknown) {
      setDiff(null);
      const message =
        e instanceof ApiError && typeof e.json?.error === "string" ? e.json.error : e instanceof Error ? e.message : String(e);
      onError?.(message);
    } finally {
      setLoading(false);
    }
  }, [projectId, onError]);

  useEffect(() => {
    setDiff(null);
    setWriteUnsupported(false);
    setActionError(null);
    setLastOutput(null);
    setCommitMsg("");
    void load();
  }, [load]);

  // Auto-refresh on WS `git_diff_changed` for this project (first tick is the
  // initial mount — the load effect above already covers it).
  const lastTickRef = useRef(refreshTick);
  useEffect(() => {
    if (refreshTick === lastTickRef.current) return;
    lastTickRef.current = refreshTick;
    void load();
  }, [refreshTick, load]);

  const runWrite = useCallback(
    async (fn: () => Promise<{ ok: true; output?: string }>, successNote: string) => {
      setBusy(true);
      setActionError(null);
      try {
        const res = await fn();
        const output = typeof res.output === "string" ? res.output.trim() : "";
        setLastOutput(output.length > 0 ? output : successNote);
        setCommitMsg("");
        await load();
      } catch (e: unknown) {
        if (isMissingEndpoint(e)) {
          setWriteUnsupported(true);
          setActionError(null);
        } else {
          setActionError(
            e instanceof ApiError && typeof e.json?.error === "string"
              ? e.json.error
              : e instanceof Error
                ? e.message
                : String(e),
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        Open a thread with a project to inspect its working-tree diff.
      </div>
    );
  }

  const files = diff?.files ?? [];
  const stagedPaths = files.filter((f) => f.staged).map((f) => f.path);
  const unstagedPaths = files.filter((f) => !f.staged).map((f) => f.path);
  const fullPatch = files.map((f) => f.patch).filter((p) => p.length > 0).join("\n");
  const writeEnabled = !writeUnsupported;
  const canCommit = commitMsg.trim().length > 0 && stagedPaths.length > 0 && !busy;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header: branch · totals · truncation · actions */}
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)]">
        {diff?.isGitRepo && diff.branch ? (
          <span className="flex min-w-0 items-center gap-1" title={`Branch: ${diff.branch}`}>
            <GitBranch className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
            <span className="max-w-[110px] truncate font-mono">{diff.branch}</span>
          </span>
        ) : diff ? (
          <span className="text-[var(--subtle-foreground)]">not a git repository</span>
        ) : (
          <span className="text-[var(--subtle-foreground)]">{loading ? "loading…" : "no diff"}</span>
        )}
        {diff && files.length > 0 ? (
          <span className="shrink-0">
            <span className="text-[var(--success)]">+{diff.totalAdditions}</span>{" "}
            <span className="text-[var(--destructive-text)]">−{diff.totalDeletions}</span>
            <span className="ml-1.5 text-[var(--subtle-foreground)]">
              {files.length} file{files.length === 1 ? "" : "s"}
              {stagedPaths.length > 0 ? ` · ${stagedPaths.length} staged` : ""}
            </span>
          </span>
        ) : null}
        {diff?.truncated ? (
          <span
            className="shrink-0 rounded border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-1 py-px text-[9px] text-[var(--warning-text)]"
            title="Patch payload exceeded the server-side cap; some file patches were dropped."
          >
            truncated
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {/* Phase T9.3: compact Watch PR / Watching badge + popover */}
          <Popover open={watchOpen} onOpenChange={setWatchOpen}>
            <PopoverTrigger
              className={cn(
                "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[10px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                activeWatches.length > 0
                  ? "text-[var(--primary)] hover:bg-[var(--state-hover)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
              title={activeWatches.length > 0 ? `${activeWatches.length} active PR watch(es)` : "Watch a pull request"}
              aria-label={activeWatches.length > 0 ? `Watching ${activeWatches.length} pull requests` : "Watch pull request"}
            >
              <GitPullRequest className="h-3 w-3" aria-hidden="true" />
              <span>{activeWatches.length > 0 ? `Watching ${activeWatches.length}` : "Watch PR"}</span>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-2.5 p-3">
              <div className="text-xs font-medium text-[var(--foreground)]">PR Watch</div>
              <p className="text-[11px] text-[var(--muted-foreground)]">
                The server polls (or receives a webhook for) this PR and wakes the thread when checks,
                comments, reviews, conflicts, merge, or close change state.
              </p>

              {watches === null ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--subtle-foreground)]">
                  Not available on this server yet — PR watches ship with a newer Noodlecup server.
                </div>
              ) : projectWatches.length === 0 ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--subtle-foreground)]">
                  No watches for this project yet.
                </div>
              ) : (
                <div className="max-h-44 space-y-1.5 overflow-y-auto">
                  {projectWatches.map((watch) => (
                    <div key={watch.id} className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]" title={watch.url ?? undefined}>
                          {watch.repository}#{watch.prNumber}
                        </span>
                        <Badge variant={watch.status === "watching" ? "success" : watch.status === "paused" ? "warning" : "muted"}>
                          {watch.status}
                        </Badge>
                        {watch.lastChecksState ? (
                          <Badge variant={watch.lastChecksState === "pass" ? "success" : watch.lastChecksState === "fail" ? "destructive" : "muted"}>
                            checks: {watch.lastChecksState}
                          </Badge>
                        ) : null}
                        {watch.lastMergeable === false ? <Badge variant="destructive">conflict</Badge> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--subtle-foreground)]">
                        <span>until {watch.untilState === "merged" ? "merged" : "checks finish"}</span>
                        {watch.lastCheckedAt ? <span>· checked {new Date(watch.lastCheckedAt).toLocaleTimeString()}</span> : null}
                        {watch.url ? (
                          <a href={watch.url} target="_blank" rel="noopener noreferrer" className="ml-auto text-[var(--primary)] hover:underline">
                            Open PR
                          </a>
                        ) : null}
                        <button
                          type="button"
                          disabled={watchBusy}
                          onClick={() => void handleWatchAction(watch.id, "check")}
                          className="cursor-pointer rounded px-1 py-0.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:opacity-40"
                        >
                          Check now
                        </button>
                        <button
                          type="button"
                          disabled={watchBusy}
                          onClick={() => void handleWatchAction(watch.id, "unwatch")}
                          className="cursor-pointer rounded px-1 py-0.5 text-[var(--destructive-text)] transition hover:bg-[var(--state-hover)] disabled:opacity-40"
                        >
                          Unwatch
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* New watch form */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2">
                <div className="flex items-center gap-1.5">
                  <Input
                    value={watchRepo}
                    onChange={(e) => setWatchRepo(e.target.value)}
                    placeholder="owner/repo"
                    aria-label="Repository slug"
                    className="h-7 min-w-0 flex-1 px-2 font-mono text-[11px]"
                  />
                  <Input
                    value={watchNumber}
                    onChange={(e) => setWatchNumber(e.target.value)}
                    placeholder="#"
                    inputMode="numeric"
                    aria-label="Pull request number"
                    className="h-7 w-14 shrink-0 px-2 font-mono text-[11px]"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <Select
                    value={watchUntil}
                    onValueChange={(v) => setWatchUntil(v === "merged" ? "merged" : "checks")}
                    items={toSelectItems(WATCH_UNTIL_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                  >
                    <SelectTrigger aria-label="Watch until" className="h-7 flex-1 px-2 text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WATCH_UNTIL_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button variant="default" size="sm" className="h-7 px-2 text-[11px]" disabled={watchBusy || !projectId} onClick={() => void handleWatch()}>
                    {watchBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
                    <span>Watch</span>
                  </Button>
                </div>
                {watchError ? <div className="text-[11px] text-[var(--destructive-text)]">{watchError}</div> : null}
                {!projectId ? (
                  <div className="text-[10px] text-[var(--subtle-foreground)]">Open a thread with a project to watch its PRs.</div>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
          {diff && files.length > 0 && profiles.length > 0 ? (
            <Popover open={reviewOpen} onOpenChange={setReviewOpen}>
              <PopoverTrigger
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                title="Dispatch read-only review to another model/profile"
              >
                <Eye className="h-3 w-3" aria-hidden="true" />
                <span>Review Diff</span>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 space-y-2.5 p-3">
                <div className="text-xs font-medium text-[var(--foreground)]">Multi-Model Review Gate</div>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Runs a strictly read-only review of this diff in a separate thread (never auto-edits files).
                </p>
                <Select
                  value={reviewProfileId}
                  onValueChange={(v) => setReviewProfileId(v ?? "")}
                  items={toSelectItems(profiles.map((p) => ({ value: p.id, label: p.name })))}
                >
                  <SelectTrigger aria-label="Reviewer profile" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {profiles.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="flex justify-end gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setReviewOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={reviewing || !reviewProfileId}
                    onClick={() => void dispatchReview()}
                  >
                    {reviewing ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
                    <span>Start review</span>
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          ) : null}
          {fullPatch.length > 0 ? <CopyButton text={fullPatch} label="Copy full patch" /> : null}
          <Button variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh diff" title="Refresh diff">
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </span>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!diff ? (
          <div className="flex h-full items-center justify-center gap-2 px-4 text-center text-xs text-[var(--muted-foreground)]">
            {loading ? "Loading diff…" : <><AlertTriangle className="h-3.5 w-3.5" /> Diff unavailable.</>}
          </div>
        ) : files.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
            {diff.isGitRepo ? "Working tree clean — nothing to show." : "This project root is not a git repository."}
          </div>
        ) : (
          files.map((file) => (
            <FileRow
              key={`${file.status}:${file.path}`}
              file={file}
              writeEnabled={writeEnabled && diff.isGitRepo}
              busy={busy}
              annotations={annotations}
              onAddAnnotation={addAnnotation}
              onDeleteAnnotation={deleteAnnotation}
              onStage={(path) => void runWrite(() => api.gitStage(projectId, [path]), "Staged")}
              onUnstage={(path) => void runWrite(() => api.gitUnstage(projectId, [path]), "Unstaged")}
              onOpenFileReference={handleOpenFileReference}
            />
          ))
        )}
      </div>

      {/* Quiet batched inline review-comments bar */}
      {annotations.length > 0 && onInsertComposerText ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-1.5">
          <span className="text-[11px] text-[var(--foreground)]">
            {annotations.length} inline comment{annotations.length === 1 ? "" : "s"} queued
          </span>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[10px]" onClick={() => setAnnotations([])}>
              Clear
            </Button>
            <Button variant="default" size="sm" className="h-6 px-2 text-[10px]" onClick={sendAnnotationsToChat}>
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>Send {annotations.length} comment{annotations.length === 1 ? "" : "s"} to chat</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Write actions footer (hidden with a quiet note when unsupported) */}
      {writeEnabled && diff?.isGitRepo ? (
        <div className="shrink-0 border-t border-[var(--border-hairline)] px-2.5 py-2">
          {actionError ? (
            <div className="mb-1.5 flex items-start gap-1.5 rounded-lg border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1 text-[11px] text-[var(--destructive-text)]">
              <span className="min-w-0 flex-1">{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                aria-label="Dismiss git error"
                className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-[var(--state-hover)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : lastOutput ? (
            <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 text-[10px] text-[var(--muted-foreground)]">
              <span className="min-w-0 flex-1 truncate font-mono" title={lastOutput}>{lastOutput}</span>
              <CopyButton text={lastOutput} label="Copy git output" />
            </div>
          ) : null}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy || unstagedPaths.length === 0}
              onClick={() => void runWrite(() => api.gitStage(projectId, unstagedPaths), "Staged all changes")}
              className="shrink-0 cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[10px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40"
              title="Stage every changed file"
            >
              Stage all
            </button>
            <button
              type="button"
              disabled={busy || stagedPaths.length === 0}
              onClick={() => void runWrite(() => api.gitUnstage(projectId, stagedPaths), "Unstaged all files")}
              className="shrink-0 cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[10px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40"
              title="Unstage every staged file"
            >
              Unstage all
            </button>
            {busy ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--subtle-foreground)]" aria-label="Working…" /> : null}
          </div>

          <div className="mt-1.5 flex items-center gap-1.5">
            <Input
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canCommit) {
                  e.preventDefault();
                  void runWrite(() => api.gitCommit(projectId, commitMsg.trim()), "Committed");
                }
              }}
              placeholder={stagedPaths.length > 0 ? "Commit message…" : "Stage files to commit"}
              aria-label="Commit message"
              disabled={busy}
              className="h-7 min-w-0 flex-1 px-2 text-xs"
            />
            <Button
              variant="default"
              size="sm"
              className="h-7 shrink-0 rounded-lg px-2 text-xs"
              disabled={!canCommit}
              onClick={() => void runWrite(() => api.gitCommit(projectId, commitMsg.trim()), "Committed")}
              title={stagedPaths.length === 0 ? "Nothing staged" : "Commit staged changes"}
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              <span>Commit</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="h-7 shrink-0 rounded-lg px-2 text-xs"
              disabled={busy}
              onClick={() => void runWrite(() => api.gitPush(projectId), "Pushed")}
              title="Push the current branch (plain push, never --force)"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Push</span>
            </Button>
          </div>
        </div>
      ) : writeUnsupported && diff?.isGitRepo ? (
        <div className="shrink-0 border-t border-[var(--border-hairline)] px-2.5 py-1.5 text-[10px] text-[var(--subtle-foreground)]">
          Git write actions (stage · commit · push) need a newer server — diff viewing still works.
        </div>
      ) : null}
    </div>
  );
}
