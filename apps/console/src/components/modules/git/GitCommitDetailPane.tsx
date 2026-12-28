import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { GitCommitDetail, GitCommitFileChange, GitCommitNode, GitPullRequest } from "@noodlecup/domain";
import { api } from "../../../api.js";
import { buildFileTree, type FileTreeNode } from "../../../lib/fileTree.js";
import { mergeFlowLabel, pullRequestForMergeCommit, splitUnifiedPatchByFile } from "../../../lib/gitGraph.js";
import { openExternalUrl } from "../../../lib/desktopBridge.js";
import { cn } from "../../../lib/cn.js";
import { CopyButton } from "../../CopyButton.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";

type FileViewMode = "list" | "tree";

const STATUS_CLASSES: Record<string, string> = {
  A: "bg-[color-mix(in_oklch,var(--success)_14%,transparent)] text-[var(--success)]",
  M: "bg-[var(--surface-selected)] text-[var(--file-accent)]",
  D: "bg-[color-mix(in_oklch,var(--destructive)_14%,transparent)] text-[var(--destructive)]",
  R: "bg-[var(--surface-warning)] text-[var(--warning-text)]",
};

function StatusBadge({ status }: { status: string }) {
  const letter = status.charAt(0).toUpperCase() || "?";
  return (
    <span
      className={cn(
        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-semibold",
        STATUS_CLASSES[letter] ?? "bg-[var(--muted)] text-[var(--muted-foreground)]",
      )}
      title={`Status ${letter}`}
    >
      {letter}
    </span>
  );
}

function Counts({ file }: { file: GitCommitFileChange }) {
  return (
    <span className="shrink-0 font-mono text-[10px] whitespace-nowrap">
      <span className="text-[var(--success)]">{file.additions === null ? "—" : `+${file.additions}`}</span>{" "}
      <span className="text-[var(--destructive)]">{file.deletions === null ? "—" : `-${file.deletions}`}</span>
    </span>
  );
}

function DiffLines({ patch }: { patch: string }) {
  if (!patch) {
    return <p className="px-3 py-2 text-[11px] text-[var(--subtle-foreground)]">No patch text for this file.</p>;
  }
  return (
    <div className="overflow-x-auto font-mono text-[11px] leading-relaxed">
      {patch.split("\n").map((line, i) => {
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git ") || line.startsWith("@@")) {
          return (
            <div key={i} className="px-3 whitespace-pre text-[var(--subtle-foreground)]">
              {line}
            </div>
          );
        }
        if (line.startsWith("+")) {
          return (
            <div key={i} className="px-3 whitespace-pre bg-[color-mix(in_oklch,var(--success)_10%,transparent)] text-[var(--success)]">
              {line}
            </div>
          );
        }
        if (line.startsWith("-")) {
          return (
            <div key={i} className="px-3 whitespace-pre bg-[color-mix(in_oklch,var(--destructive)_10%,transparent)] text-[var(--destructive)]">
              {line}
            </div>
          );
        }
        return (
          <div key={i} className="px-3 whitespace-pre text-[var(--muted-foreground)]">
            {line}
          </div>
        );
      })}
    </div>
  );
}

function TreeRows({
  nodes,
  byPath,
  selectedPath,
  onSelect,
  depth = 0,
}: {
  nodes: FileTreeNode[];
  byPath: Map<string, GitCommitFileChange>;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  depth?: number;
}) {
  return (
    <>
      {nodes.map((node) =>
        node.type === "dir" ? (
          <div key={node.path}>
            <div
              className="truncate px-3 py-0.5 font-mono text-[11px] text-[var(--subtle-foreground)]"
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              title={node.path}
            >
              {node.name}/
            </div>
            <TreeRows nodes={node.children} byPath={byPath} selectedPath={selectedPath} onSelect={onSelect} depth={depth + 1} />
          </div>
        ) : (
          (() => {
            const file = byPath.get(node.path);
            if (!file) return null;
            return (
              <button
                key={node.path}
                type="button"
                onClick={() => onSelect(file.path)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-1.5 py-0.5 pr-3 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  selectedPath === file.path ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                )}
                style={{ paddingLeft: `${12 + depth * 14}px` }}
                title={file.path}
              >
                <StatusBadge status={file.status} />
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]">{node.name}</span>
                <Counts file={file} />
              </button>
            );
          })()
        ),
      )}
    </>
  );
}

/**
 * Commit detail split drawer (Git Graph+ addendum): bottom pane inside the
 * graph panel showing full SHA, parents (clickable — selects + scrolls),
 * refs, message, changed files (List | Tree), and the per-file diff.
 * Fetches `GET /api/projects/:id/git/commits/:hash` for the selected hash.
 */
export function GitCommitDetailPane({
  projectId,
  hash,
  commits,
  prs,
  onClose,
  onSelectCommit,
}: {
  projectId: string;
  hash: string | null;
  /** Loaded graph commits (for honest merge-flow labels from real refs). */
  commits?: readonly GitCommitNode[];
  /** Real PRs (for the clickable `PR #N merged` badge on merge commits). */
  prs?: readonly GitPullRequest[];
  onClose: () => void;
  onSelectCommit: (hash: string) => void;
}) {
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<FileViewMode>("list");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  useEffect(() => {
    if (!hash) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await api.projectGitCommitDetail(projectId, hash);
        if (cancelled) return;
        setDetail(result);
        setSelectedFile(result.files[0]?.path ?? null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message.split("\n")[0] ?? "Failed to load commit" : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, hash]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const patchesByPath = useMemo(() => (detail ? splitUnifiedPatchByFile(detail.patch) : new Map<string, string>()), [detail]);
  const filesByPath = useMemo(() => new Map((detail?.files ?? []).map((f) => [f.path, f] as const)), [detail]);
  const tree = useMemo(() => {
    if (!detail) return [];
    return buildFileTree(detail.files.map((f) => ({ path: f.path, name: f.path.split("/").pop() ?? f.path })));
  }, [detail]);

  if (!hash) return null;

  return (
    <section
      aria-label="Commit details"
      className="flex max-h-[42%] shrink-0 flex-col border-t border-[var(--border-hairline)] bg-[var(--background)]"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--foreground)]">
          {detail ? detail.subject || detail.shortHash : loading ? "Loading commit…" : "Commit details"}
        </span>
        {detail ? <CopyButton text={detail.hash} label="Copy full SHA" className="shrink-0" /> : null}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close commit details"
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="px-3 py-3 text-[11px] text-[var(--destructive-text)]">{error}</p>
        ) : loading && !detail ? (
          <p className="px-3 py-3 text-[11px] text-[var(--muted-foreground)]">Reading commit…</p>
        ) : detail ? (
          <div className="flex min-h-full flex-col lg:flex-row">
            <div className="min-w-0 flex-1 px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] text-[var(--muted-foreground)]" title={detail.hash}>
                  {detail.hash}
                </span>
                {detail.refs.map((ref) => (
                  <Badge
                    key={`${ref.kind}:${ref.name}`}
                    variant={ref.kind === "head" ? "accent" : ref.kind === "tag" ? "outline" : "muted"}
                    className="px-1.5 py-0 text-[10px]"
                  >
                    {ref.kind === "head" ? "HEAD" : ref.name}
                  </Badge>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--muted-foreground)]">
                <span className="text-[var(--foreground)]">{detail.author}</span>
                {detail.authorEmail ? <span className="font-mono"> &lt;{detail.authorEmail}&gt;</span> : null}
                {" · "}
                <span title={detail.authorDate}>{detail.authorDate}</span>
              </p>
              {detail.parents.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">Parent</span>
                  {detail.parents.map((parent) => (
                    <button
                      key={parent}
                      type="button"
                      onClick={() => onSelectCommit(parent)}
                      title={`Select parent ${parent}`}
                      className="cursor-pointer rounded border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    >
                      {parent.slice(0, 7)}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 text-[10px] text-[var(--subtle-foreground)]">Root commit (no parents)</p>
              )}
              {detail.parents.length >= 2 ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                    Merge
                  </Badge>
                  <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                    {mergeFlowLabel({ parents: detail.parents, refs: detail.refs }, commits) ??
                      `${detail.parents.length} parents: ${detail.parents.map((p) => p.slice(0, 7)).join(" + ")}`}
                  </span>
                  {(() => {
                    const mergedPr = pullRequestForMergeCommit(prs, detail.hash);
                    return mergedPr && mergedPr.state === "MERGED" ? (
                      <button
                        type="button"
                        title={mergedPr.url ? `Open PR #${mergedPr.number}: ${mergedPr.title}` : `PR #${mergedPr.number} merged`}
                        onClick={() => {
                          if (mergedPr.url) void openExternalUrl(mergedPr.url);
                        }}
                        className="inline-flex shrink-0 cursor-pointer items-center rounded-full bg-[color-mix(in_oklch,var(--success)_16%,transparent)] px-1.5 py-px text-[10px] font-semibold text-[var(--success)] transition outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                      >
                        PR #{mergedPr.number} merged
                      </button>
                    ) : null;
                  })()}
                </div>
              ) : null}
              {detail.body.trim() ? (
                <pre className="mt-2 font-sans text-[12px] leading-relaxed whitespace-pre-wrap text-[var(--foreground)]">{detail.body.trim()}</pre>
              ) : null}

              <div className="mt-3 flex items-center gap-1.5">
                <span className="text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
                  Changed files ({detail.files.length})
                </span>
                <span className="ml-auto inline-flex overflow-hidden rounded-md border border-[var(--border-hairline)]" role="group" aria-label="File view mode">
                  {(["list", "tree"] as const).map((m) => (
                    <Button
                      key={m}
                      variant={mode === m ? "secondary" : "ghost"}
                      size="xs"
                      className={cn("rounded-none border-0", mode === m && "bg-[var(--surface-selected)]")}
                      aria-pressed={mode === m}
                      onClick={() => setMode(m)}
                    >
                      <span>{m === "list" ? "List" : "Tree"}</span>
                    </Button>
                  ))}
                </span>
              </div>

              {detail.files.length === 0 ? (
                <p className="py-2 text-[11px] text-[var(--subtle-foreground)]">No file changes reported for this commit.</p>
              ) : mode === "list" ? (
                <ul className="mt-1">
                  {detail.files.map((file) => (
                    <li key={file.path}>
                      <button
                        type="button"
                        onClick={() => setSelectedFile(file.path)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                          selectedFile === file.path ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                        )}
                        title={file.path}
                      >
                        <StatusBadge status={file.status} />
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]">{file.path}</span>
                        <Counts file={file} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-1">
                  <TreeRows nodes={tree} byPath={filesByPath} selectedPath={selectedFile} onSelect={setSelectedFile} />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1 border-t border-[var(--border-hairline)] lg:border-t-0 lg:border-l">
              {detail.patchTruncated ? (
                <p className="border-b border-[var(--border-hairline)] bg-[var(--surface-warning)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
                  Patch truncated — showing the first part only.
                </p>
              ) : null}
              {selectedFile ? (
                <DiffLines patch={patchesByPath.get(selectedFile) ?? ""} />
              ) : (
                <p className="px-3 py-2 text-[11px] text-[var(--subtle-foreground)]">Select a file to see its diff.</p>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
