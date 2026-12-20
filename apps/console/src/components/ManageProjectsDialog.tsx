import { useState } from "react";
import { Check, FolderInput, Pencil, Plus, Trash2 } from "lucide-react";
import type { ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { api } from "../api.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "./ui/dialog.js";
import { Input } from "./ui/input.js";
import { errMessage, FolderBrowserDialog } from "./FolderBrowserDialog.js";

/**
 * Project manager: inline rename, folder change (via the folder browser in
 * `pickOnly` mode), thread-count aware delete confirmation, and a footer
 * "+ Add Project" action that opens the folder browser in create mode.
 */
export function ManageProjectsDialog({
  open,
  onClose,
  projects,
  threads,
  onChanged,
  onCreateProject,
}: {
  open: boolean;
  onClose: () => void;
  projects: ProjectRecord[];
  threads: ThreadRecord[];
  onChanged: () => Promise<void> | void;
  onCreateProject: (name: string, rootPath: string) => Promise<void>;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [changeFolderId, setChangeFolderId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeFolderProject = projects.find((p) => p.id === changeFolderId) ?? null;
  const browserOpen = adding || changeFolderProject !== null;

  const resetRowState = () => { setEditingId(null); setConfirmDeleteId(null); setError(null); };

  const saveName = async (project: ProjectRecord) => {
    const name = editName.trim();
    if (!name || busy) return;
    setBusy(true); setError(null);
    try {
      await api.patchProject(project.id, { name });
      setEditingId(null);
      await onChanged();
    } catch (e) {
      setError(errMessage(e, "Failed to rename project"));
    } finally {
      setBusy(false);
    }
  };

  const removeProject = async (project: ProjectRecord) => {
    setBusy(true); setError(null);
    try {
      await api.deleteProject(project.id);
      setConfirmDeleteId(null);
      await onChanged();
    } catch (e) {
      setError(errMessage(e, "Failed to delete project"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent title="Manage Projects" onClose={onClose} className="max-w-lg">
          <DialogDescription className="mb-3">Rename projects, point them at a different folder, or remove them.</DialogDescription>

          <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
            {projects.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-6 text-center text-xs text-[var(--muted-foreground)]">
                No projects yet — add one below.
              </div>
            ) : (
              projects.map((project) => {
                const threadCount = threads.filter((t) => t.projectId === project.id).length;
                const isEditing = editingId === project.id;
                const isConfirming = confirmDeleteId === project.id;
                return (
                  <div key={project.id} className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-2.5">
                    <div className="flex items-center gap-1.5">
                      {isEditing ? (
                        <>
                          <Input
                            autoFocus
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); void saveName(project); }
                              if (e.key === "Escape") setEditingId(null);
                            }}
                            className="h-7 min-w-0 flex-1 text-xs"
                          />
                          <Button variant="ghost" size="icon-sm" title="Save name" disabled={!editName.trim() || busy} onClick={() => void saveName(project)}>
                            <Check className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      ) : (
                        <>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={project.name}>{project.name}</span>
                          <span
                            className="shrink-0 rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]"
                            title={`${threadCount} thread${threadCount === 1 ? "" : "s"}`}
                          >
                            {threadCount} {threadCount === 1 ? "thread" : "threads"}
                          </span>
                          <Button variant="ghost" size="icon-sm" title="Rename project" onClick={() => { resetRowState(); setEditingId(project.id); setEditName(project.name); }}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button variant="ghost" size="icon-sm" title="Change folder" onClick={() => { resetRowState(); setChangeFolderId(project.id); }}>
                            <FolderInput className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            title="Delete project"
                            className="hover:text-[var(--destructive-text)]"
                            onClick={() => { resetRowState(); setConfirmDeleteId(project.id); }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-[var(--muted-foreground)]" title={project.rootPath}>{project.rootPath}</div>
                    {isConfirming ? (
                      <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1.5 text-xs text-[var(--destructive-text)]">
                        <span className="min-w-0 flex-1">
                          Delete “{project.name}” and its {threadCount} thread{threadCount === 1 ? "" : "s"}?
                        </span>
                        <Button variant="outline" size="xs" onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                        <Button variant="destructiveSolid" size="xs" disabled={busy} onClick={() => void removeProject(project)}>Delete</Button>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          {error ? <div className="mt-2 text-xs text-[var(--destructive-text)]">{error}</div> : null}

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--muted-foreground)]">
              {projects.length} project{projects.length === 1 ? "" : "s"}
            </span>
            <Button variant="default" size="sm" onClick={() => { resetRowState(); setAdding(true); }}>
              <Plus className="h-3.5 w-3.5" /> Add Project
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <FolderBrowserDialog
        open={browserOpen}
        onClose={() => { setAdding(false); setChangeFolderId(null); }}
        title={changeFolderProject ? "Change Folder" : "Add Project"}
        pickOnly={changeFolderProject !== null}
        initialPath={changeFolderProject?.rootPath}
        onPick={async (folderPath, projectName) => {
          if (changeFolderProject) {
            await api.patchProject(changeFolderProject.id, { rootPath: folderPath });
          } else {
            await onCreateProject(projectName, folderPath);
          }
          setAdding(false);
          setChangeFolderId(null);
          await onChanged();
        }}
      />
    </>
  );
}
