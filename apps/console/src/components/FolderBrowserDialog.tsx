import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronRight, Eye, EyeOff, Folder, FolderPlus, GitBranch, Home, Search } from "lucide-react";
import type { FsEntry, FsListResponse } from "@noodlecup/domain";
import { ApiError, api } from "../api.js";
import { cn } from "../lib/cn.js";
import { computeClonePreviewPath } from "../lib/threadSettings.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "./ui/dialog.js";
import { Input } from "./ui/input.js";

const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
export const errMessage = (e: unknown, fallback: string) =>
  e instanceof ApiError && typeof e.json?.error === "string" ? e.json.error : e instanceof Error ? e.message : fallback;

const chipClass =
  "inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";

/**
 * Server-backed device folder browser. Browsing is directories-only; the footer
 * confirms the chosen absolute path and (unless `pickOnly`) a project name.
 */
export function FolderBrowserDialog({
  open,
  onClose,
  title = "Browse Folders",
  initialPath,
  pickOnly = false,
  cloneIntoHostFolders = false,
  onCloned,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  initialPath?: string;
  /** Pick a folder for an existing project: hides the project name field. */
  pickOnly?: boolean;
  /** Mirrors Settings → Threads `cloneIntoHostFolders` for live destination preview. */
  cloneIntoHostFolders?: boolean;
  /** Fired after a repository clone successfully creates a project. */
  onCloned?: () => Promise<void> | void;
  onPick: (folderPath: string, projectName: string) => Promise<void> | void;
}) {
  const [mode, setMode] = useState<"browse" | "clone">("browse");
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneBaseDir, setCloneBaseDir] = useState(initialPath ?? "");
  const [cloneName, setCloneName] = useState("");
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [listing, setListing] = useState<FsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(null);
  const [selected, setSelected] = useState<FsEntry | null>(null);
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [newFolder, setNewFolder] = useState("");
  const [creating, setCreating] = useState(false);
  const [mkdirError, setMkdirError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const targetRef = useRef<string | undefined>(undefined);

  const load = useCallback(async (target?: string, hidden = false) => {
    targetRef.current = target;
    setLoading(true);
    setLoadError(null);
    try {
      setListing(await api.fsList(target, hidden));
      setSelected(null);
    } catch (e) {
      setListing(null);
      setLoadError({ status: e instanceof ApiError ? e.status : 500, message: errMessage(e, "Failed to open folder") });
    } finally {
      setLoading(false);
    }
  }, []);

  // Reset to a clean state whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setMode("browse");
    setCloneUrl(""); setCloneBaseDir(initialPath ?? ""); setCloneName("");
    setCloning(false); setCloneError(null);
    setFilter(""); setNameTouched(false); setProjectName(""); setNewFolder("");
    setMkdirError(null); setSubmitError(null);
    setShowHidden(false);
    void load(initialPath, false);
  }, [open, initialPath, load]);

  const clonePreview = useMemo(
    () => computeClonePreviewPath(cloneUrl, cloneBaseDir || initialPath || "~", cloneIntoHostFolders),
    [cloneUrl, cloneBaseDir, initialPath, cloneIntoHostFolders],
  );

  const handleClone = async () => {
    if (!cloneUrl.trim() || cloning) return;
    setCloning(true);
    setCloneError(null);
    try {
      await api.cloneProject({
        url: cloneUrl.trim(),
        ...(cloneBaseDir.trim() ? { baseDir: cloneBaseDir.trim() } : {}),
        ...(cloneName.trim() ? { name: cloneName.trim() } : {}),
      });
      await onCloned?.();
      onClose();
    } catch (e) {
      setCloneError(errMessage(e, "Failed to clone repository"));
    } finally {
      setCloning(false);
    }
  };

  const navigate = (p: string) => void load(p, showHidden);

  const toggleHidden = () => {
    const next = !showHidden;
    setShowHidden(next);
    void load(targetRef.current, next);
  };

  const crumbs = useMemo(() => {
    if (!listing) return [];
    if (listing.path === "/") return [{ label: "/", path: "/" }];
    const acc: { label: string; path: string }[] = [];
    let cur = "";
    for (const part of listing.path.split("/").filter(Boolean)) { cur += `/${part}`; acc.push({ label: part, path: cur }); }
    return acc;
  }, [listing]);

  const visible = useMemo(() => {
    const entries = listing?.entries ?? [];
    const f = filter.trim().toLowerCase();
    return f ? entries.filter((e) => e.name.toLowerCase().includes(f)) : entries;
  }, [listing, filter]);

  const handleCreateFolder = async () => {
    const name = newFolder.trim();
    if (!name || !listing || creating) return;
    setCreating(true); setMkdirError(null);
    try {
      const created = await api.fsMkdir({ parentPath: listing.path, name });
      setNewFolder("");
      await load(listing.path, showHidden);
      setSelected(created);
    } catch (e) {
      setMkdirError(errMessage(e, "Failed to create folder"));
    } finally {
      setCreating(false);
    }
  };

  // Auto-fill the project name from the selected folder until the user edits it.
  useEffect(() => {
    if (!pickOnly && selected && !nameTouched) setProjectName(baseName(selected.path));
  }, [selected, pickOnly, nameTouched]);

  const handleSubmit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true); setSubmitError(null);
    try {
      await onPick(selected.path, pickOnly ? "" : projectName.trim() || baseName(selected.path));
      onClose();
    } catch (e) {
      setSubmitError(errMessage(e, "Failed to save project"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title={title} onClose={onClose} className="max-w-lg">
        <DialogDescription className="mb-3">
          {pickOnly
            ? "Pick the new folder for this project."
            : mode === "clone"
              ? "Clone a Git repository (HTTPS or SSH) into your workspace."
              : "Browse your device and pick the project folder."}
        </DialogDescription>

        {!pickOnly ? (
          <div className="mb-3 flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-1">
            <button
              type="button"
              onClick={() => setMode("browse")}
              className={cn(
                "flex-1 cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition",
                mode === "browse"
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              Local folder
            </button>
            <button
              type="button"
              onClick={() => setMode("clone")}
              className={cn(
                "inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition",
                mode === "clone"
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              Clone repository
            </button>
          </div>
        ) : null}

        {!pickOnly && mode === "clone" ? (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--muted-foreground)]" htmlFor="clone-repo-url">
                Repository URL
              </label>
              <Input
                id="clone-repo-url"
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                placeholder="https://github.com/owner/repo.git"
                className="h-8 w-full font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted-foreground)]" htmlFor="clone-base-dir">
                Base directory
              </label>
              <Input
                id="clone-base-dir"
                value={cloneBaseDir}
                onChange={(e) => setCloneBaseDir(e.target.value)}
                placeholder="~/"
                className="h-8 w-full font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted-foreground)]" htmlFor="clone-project-name">
                Project name (optional)
              </label>
              <Input
                id="clone-project-name"
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                placeholder="Defaults to repository name"
                className="h-8 w-full text-sm"
              />
            </div>
            <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-[11px]">
              <span className="text-[var(--muted-foreground)]">
                Destination{cloneIntoHostFolders ? " (ghq host folder layout)" : ""}:{" "}
              </span>
              <code className="font-mono text-[var(--foreground)]">
                {clonePreview ?? "Enter a valid https:// or ssh:// git URL"}
              </code>
            </div>
            {cloneError ? <div className="text-xs text-[var(--destructive-text)]">{cloneError}</div> : null}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
              <Button
                variant="default"
                size="sm"
                disabled={!clonePreview || cloning}
                onClick={() => void handleClone()}
              >
                {cloning ? "Cloning…" : "Clone & Add Project"}
              </Button>
            </div>
          </div>
        ) : (
        <>

        <div className="flex flex-wrap items-center gap-1.5">
          {listing?.quickRoots.map((root) => (
            <button key={root.path} type="button" className={chipClass} onClick={() => navigate(root.path)}>
              {root.label === "Home" ? <Home className="h-3 w-3" /> : null}{root.label}
            </button>
          ))}
          <div className="mx-0.5 h-4 w-px bg-[var(--border)]" />
          <Button variant="ghost" size="xs" disabled={!listing?.parentPath} onClick={() => listing?.parentPath && navigate(listing.parentPath)} title="Up one level">
            <ArrowUp className="h-3 w-3" /> Up
          </Button>
          <Button variant="ghost" size="xs" onClick={toggleHidden} title={showHidden ? "Hide dotfolders" : "Show dotfolders"}>
            {showHidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />} Hidden
          </Button>
        </div>

        <div className="mt-2 flex items-center gap-0.5 overflow-x-auto whitespace-nowrap text-xs text-[var(--muted-foreground)]">
          {crumbs.map((crumb, i) => (
            <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
              {i > 0 ? <ChevronRight className="h-3 w-3 text-[var(--subtle-foreground)]" /> : null}
              <button type="button" className="cursor-pointer rounded px-1 py-0.5 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]" onClick={() => navigate(crumb.path)}>
                {crumb.label}
              </button>
            </span>
          ))}
        </div>

        <div className="mt-2 flex gap-1.5">
          <Input value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="New folder name" className="h-7 min-w-0 flex-1 text-xs"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleCreateFolder(); } }} />
          <Button variant="secondary" size="xs" onClick={() => void handleCreateFolder()} disabled={!newFolder.trim() || !listing || creating}>
            <FolderPlus className="h-3 w-3" /> {creating ? "Creating…" : "New Folder"}
          </Button>
        </div>
        {mkdirError ? <div className="mt-1 text-xs text-[var(--destructive-text)]">{mkdirError}</div> : null}

        <div className="relative mt-2">
          <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]" />
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter folders…" className="h-7 w-full pl-7 text-xs" />
        </div>

        <DirectoryList loading={loading} loadError={loadError} entries={visible} filterText={filter} selectedPath={selected?.path ?? null}
          onSelect={setSelected} onOpen={navigate} onRetry={() => void load(targetRef.current, showHidden)} />

        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="shrink-0 text-[var(--muted-foreground)]">Folder:</span>
            <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--foreground)]">{selected?.path ?? "No folder selected"}</code>
          </div>
          {!pickOnly ? (
            <div>
              <label className="mb-1 block text-xs text-[var(--muted-foreground)]" htmlFor="folder-browser-project-name">Project name</label>
              <Input id="folder-browser-project-name" value={projectName} placeholder="My Project" className="h-8 w-full text-sm"
                onChange={(e) => { setNameTouched(true); setProjectName(e.target.value); }} />
            </div>
          ) : null}
          {submitError ? <div className="text-xs text-[var(--destructive-text)]">{submitError}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button variant="default" size="sm" disabled={!selected || submitting} onClick={() => void handleSubmit()}>
              {submitting ? "Working…" : pickOnly ? "Use This Folder" : "Add Project"}
            </Button>
          </div>
        </div>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface DirectoryListProps {
  loading: boolean;
  loadError: { status: number; message: string } | null;
  entries: FsEntry[];
  filterText: string;
  selectedPath: string | null;
  onSelect: (entry: FsEntry) => void;
  onOpen: (path: string) => void;
  onRetry: () => void;
}

/** Fixed-height scrollable directory list with loading / error / empty states. */
function DirectoryList({ loading, loadError, entries, filterText, selectedPath, onSelect, onOpen, onRetry }: DirectoryListProps) {
  return (
    <div className="mt-2 h-[280px] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-1">
      {loading ? (
        <div className="flex h-full items-center justify-center text-xs text-[var(--muted-foreground)]">Loading…</div>
      ) : loadError ? (
        <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center text-xs">
          <span className="font-medium text-[var(--destructive-text)]">{loadError.status === 403 ? "Permission denied" : loadError.status === 404 ? "Folder not found" : "Could not open folder"}</span>
          <span className="text-[var(--muted-foreground)]">{loadError.message}</span>
          <Button variant="outline" size="xs" onClick={onRetry}>Retry</Button>
        </div>
      ) : entries.length === 0 ? (
        <div className="flex h-full items-center justify-center text-xs text-[var(--muted-foreground)]">
          {filterText.trim() ? `No folders match “${filterText.trim()}”` : "No subfolders here"}
        </div>
      ) : (
        entries.map((entry) => {
          const isSelected = selectedPath === entry.path;
          return (
            <div key={entry.path} className="group flex items-center gap-0.5">
              <button type="button" onClick={() => onSelect(entry)} onDoubleClick={() => onOpen(entry.path)}
                className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition",
                  isSelected ? "bg-[var(--surface-selected)] text-[var(--foreground)]" : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]")}>
                <Folder className={cn("h-4 w-4 shrink-0", isSelected ? "text-[var(--file-accent)]" : "text-[var(--subtle-foreground)]")} />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.isGitRepo ? <Badge variant="outline" className="shrink-0 px-1 text-[9px] uppercase tracking-wide">git</Badge> : null}
              </button>
              <button type="button" aria-label={`Open ${entry.name}`} title={`Open ${entry.name}`} onClick={() => onOpen(entry.path)}
                className={cn("cursor-pointer rounded p-1 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  isSelected ? "text-[var(--muted-foreground)]" : "text-[var(--subtle-foreground)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}
