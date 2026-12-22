import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, GitBranch, RefreshCw } from "lucide-react";
import type { GitDiffFile, ProjectGitDiff } from "@noodlecup/domain";
import { api, ApiError } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";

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

/** One diff line tinted by kind — OKLCH `color-mix` tokens only, zero hex. */
function DiffLine({ line }: { line: string }) {
  const cls = line.startsWith("+")
    ? "bg-[color-mix(in_oklch,var(--success)_10%,transparent)] text-[var(--success)]"
    : line.startsWith("-")
      ? "bg-[color-mix(in_oklch,var(--destructive)_10%,transparent)] text-[var(--destructive-text)]"
      : line.startsWith("@@")
        ? "text-[var(--primary)]"
        : line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")
          ? "text-[var(--muted-foreground)]"
          : "text-[var(--readback-foreground)]";
  return (
    <div className={cn("whitespace-pre-wrap break-all px-2", cls)}>
      {line.length > 0 ? line : "\u00a0"}
    </div>
  );
}

function FileRow({ file }: { file: GitDiffFile }) {
  const [open, setOpen] = useState(false);
  const lines = file.patch.length > 0 ? file.patch.split("\n") : [];
  return (
    <div className="border-b border-[var(--border-hairline)] last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition hover:bg-[var(--state-hover)]"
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
          {file.path}
        </span>
        {file.additions > 0 ? <span className="shrink-0 text-[10px] text-[var(--success)]">+{file.additions}</span> : null}
        {file.deletions > 0 ? <span className="shrink-0 text-[10px] text-[var(--destructive-text)]">−{file.deletions}</span> : null}
      </button>
      {open ? (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--surface-recessed)] py-1 font-mono text-[11px] leading-[1.5]">
          {lines.length > 0 ? (
            lines.map((line, i) => <DiffLine key={i} line={line} />)
          ) : (
            <div className="px-2 py-1 text-[var(--subtle-foreground)]">No patch text (dropped by the size cap).</div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Live server-backed diff viewer for one project (blueprint §4.2): changed
 * file list with `+`/`-` counts and status badges, expandable tinted patch
 * view, refresh, and copy-the-whole-patch. Non-git roots report an honest
 * empty state instead of faking content.
 */
export function GitDiffTab({ projectId, onError }: { projectId: string | null; onError?: (message: string) => void }) {
  const [diff, setDiff] = useState<ProjectGitDiff | null>(null);
  const [loading, setLoading] = useState(false);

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
    void load();
  }, [load]);

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        Open a thread with a project to inspect its working-tree diff.
      </div>
    );
  }

  const fullPatch = diff?.files.map((f) => f.patch).filter((p) => p.length > 0).join("\n") ?? "";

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
        {diff && diff.files.length > 0 ? (
          <span className="shrink-0">
            <span className="text-[var(--success)]">+{diff.totalAdditions}</span>{" "}
            <span className="text-[var(--destructive-text)]">−{diff.totalDeletions}</span>
            <span className="ml-1.5 text-[var(--subtle-foreground)]">
              {diff.files.length} file{diff.files.length === 1 ? "" : "s"}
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
        ) : diff.files.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
            {diff.isGitRepo ? "Working tree clean — nothing to show." : "This project root is not a git repository."}
          </div>
        ) : (
          diff.files.map((file) => <FileRow key={`${file.status}:${file.path}`} file={file} />)
        )}
      </div>
    </div>
  );
}
