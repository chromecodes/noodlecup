import { useEffect, useMemo, useRef, useState } from "react";
import type { GitStatus } from "@noodlecup/domain";
import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, GitBranch, Plus, Search, TriangleAlert } from "lucide-react";
import { api, ApiError } from "../api.js";
import { cn } from "../lib/cn.js";

export interface GitBranchSelectorProps {
  projectId: string | null;
  status: GitStatus | null;
  loading?: boolean;
  disabled?: boolean;
  onStatusChange: (next: GitStatus) => void;
  onError?: (message: string) => void;
}

/** First line of an `ApiError` body, so the popover shows git's own words. */
function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const fromJson = e.json?.error;
    if (typeof fromJson === "string" && fromJson.length > 0) return fromJson;
    return e.bodyText || `Request failed (${e.status})`;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * BB-style branch picker for one project root: compact trigger showing the
 * current branch with dirty and ahead/behind hints, plus a popover that lists
 * local branches, warns on a dirty working tree, and creates new branches
 * inline. Renders nothing for a missing project or a non-git root.
 */
export function GitBranchSelector({
  projectId,
  status,
  loading = false,
  disabled = false,
  onStatusChange,
  onError,
}: GitBranchSelectorProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [newBranch, setNewBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setFilter("");
      setNewBranch("");
      setError(null);
    }
  }, [open]);

  const branches = status?.branches ?? [];
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (q.length === 0) return branches;
    return branches.filter((b) => b.toLowerCase().includes(q));
  }, [branches, filter]);

  if (!projectId || !status?.isGitRepo) return null;

  const inactive = disabled || loading || busy;
  const ahead = status.ahead ?? 0;
  const behind = status.behind ?? 0;

  const report = (message: string) => {
    setError(message);
    onError?.(message);
  };

  /** Run a mutating call; resolves `false` when the call was blocked or failed. */
  const run = async (action: () => Promise<GitStatus>): Promise<boolean> => {
    if (inactive) return false;
    setBusy(true);
    setError(null);
    try {
      onStatusChange(await action());
      return true;
    } catch (e) {
      report(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const pickBranch = (branch: string) => {
    if (branch === status.branch) {
      setOpen(false);
      return;
    }
    void run(() => api.checkoutProjectBranch(projectId, branch));
  };

  const submitBranch = async () => {
    const name = newBranch.trim();
    if (name.length === 0 || busy) return;
    // Clear the draft only on success; a failure keeps the typed name so the
    // user can correct it without retyping.
    const created = await run(() => api.createProjectBranch(projectId, name, true));
    if (created) setNewBranch("");
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => setOpen(next)}
    >
      <Popover.Trigger
        disabled={disabled}
        className={cn(
          "flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-[11px] transition outline-none",
          "hover:border-[var(--border)] hover:bg-[var(--state-hover)]",
          "focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          "disabled:cursor-not-allowed disabled:opacity-50",
          open && "border-[var(--border)] bg-[var(--state-hover)]",
        )}
        aria-label="Select git branch"
      >
        <GitBranch className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        <span className="max-w-[120px] truncate font-mono" title={status.branch ?? undefined}>
          {loading ? "…" : (status.branch ?? "—")}
        </span>
        {status.dirty ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]"
            title={`${status.changedCount} uncommitted change${status.changedCount === 1 ? "" : "s"}`}
            aria-label="Uncommitted changes"
          />
        ) : null}
        {ahead > 0 || behind > 0 ? (
          <span
            className="shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)]"
            title={ahead > 0 && behind > 0 ? `${ahead} ahead, ${behind} behind` : ahead > 0 ? `${ahead} ahead` : `${behind} behind`}
          >
            {ahead > 0 ? `↑${ahead}` : ""}
            {behind > 0 ? `↓${behind}` : ""}
          </span>
        ) : null}
        <ChevronDown
          className={cn("h-3 w-3 shrink-0 text-[var(--subtle-foreground)] transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={8} className="z-50">
          <Popover.Popup
            initialFocus={searchRef}
            className="w-[260px] rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1 text-[var(--foreground)] shadow-xl outline-none"
          >
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
              <input
                ref={searchRef}
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter branches…"
                aria-label="Filter branches"
                className="w-full bg-transparent text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
              />
            </div>

            {status.dirty ? (
              <div className="mt-1 flex items-start gap-1.5 rounded-lg border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-2 py-1.5 text-[11px] leading-snug text-[var(--warning-text)]">
                <TriangleAlert className="mt-px h-3 w-3 shrink-0" aria-hidden />
                <span>
                  {status.changedCount} uncommitted change{status.changedCount === 1 ? "" : "s"}. Commit or stash before switching
                  branches.
                </span>
              </div>
            ) : null}

            <div className="mt-1 max-h-[200px] overflow-y-auto py-0.5">
              {filtered.map((branch) => {
                const active = branch === status.branch;
                return (
                  <button
                    type="button"
                    key={branch}
                    onClick={() => pickBranch(branch)}
                    disabled={inactive}
                    title={branch}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-xs transition",
                      "disabled:cursor-not-allowed disabled:opacity-50",
                      active
                        ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{branch}</span>
                    {active ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--file-accent)]" aria-hidden /> : null}
                  </button>
                );
              })}
              {filtered.length === 0 ? (
                <div className="px-2 py-3 text-center text-xs text-[var(--subtle-foreground)]">
                  No branches match “{filter}”.
                </div>
              ) : null}
            </div>

            {error ? (
              <div className="mt-1 rounded-lg border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1.5 text-[11px] leading-snug text-[var(--destructive-text)]">
                {error}
              </div>
            ) : null}

            <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">
              <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5 focus-within:border-[var(--surface-selected-border)]">
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                <input
                  type="text"
                  value={newBranch}
                  onChange={(e) => setNewBranch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitBranch();
                    }
                  }}
                  placeholder="Create branch…"
                  aria-label="New branch name"
                  disabled={inactive}
                  className="w-full bg-transparent font-mono text-xs text-[var(--foreground)] outline-none placeholder:font-sans placeholder:text-[var(--subtle-foreground)] disabled:cursor-not-allowed disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => void submitBranch()}
                  disabled={inactive || newBranch.trim().length === 0}
                  className="shrink-0 cursor-pointer rounded bg-[var(--primary)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--primary-foreground)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? "…" : "Create"}
                </button>
              </div>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}