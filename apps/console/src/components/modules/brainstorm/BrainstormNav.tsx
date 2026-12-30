import { useState } from "react";
import { MessageSquare, PenTool, Plus, Search, Trash2 } from "lucide-react";
import type { BrainstormBoardSummary, BrainstormTemplateId } from "../../../api.js";
import { formatRelativeSeen } from "../../../lib/mobile.js";
import { filterBoards, groupBoardsByProject } from "../../../lib/brainstormUi.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../../ui/dialog.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";
import { BRAINSTORM_TEMPLATES } from "../../../lib/brainstormUi.js";
import { useBrainstormModule } from "./BrainstormModuleContext.js";

/**
 * Brainstorm Module Nav Column: all boards grouped by project (search +
 * linked-thread badge), `+ New Board` with the template picker, and two-step
 * delete — mirroring the Notes / Git nav recipes.
 */
export function BrainstormNav() {
  const mod = useBrainstormModule();
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<BrainstormBoardSummary | null>(null);

  const projectOrder = mod.projects.map((p) => p.id);
  const projectName = (projectId: string | null): string =>
    projectId ? (mod.projects.find((p) => p.id === projectId)?.name ?? "Unknown project") : "No project";
  const groups = groupBoardsByProject(filterBoards(mod.boards, mod.search), projectOrder);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--background)]">
      {/* Search + New Board */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--subtle-foreground)]" aria-hidden />
          <input
            value={mod.search}
            onChange={(e) => mod.setSearch(e.target.value)}
            placeholder="Search boards"
            aria-label="Search brainstorm boards"
            className="h-7 w-full rounded-md border border-[var(--border)] bg-[var(--surface-raised)] pl-7 pr-2 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          />
        </div>
        <Button variant="default" size="sm" onClick={() => setCreateOpen(true)} aria-label="New board">
          <Plus className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">New Board</span>
        </Button>
      </div>

      {/* Board list grouped by project */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {mod.loading ? (
          <p className="px-2 py-4 text-xs text-[var(--muted-foreground)]">Loading boards…</p>
        ) : mod.unavailable ? (
          <p className="px-2 py-4 text-xs leading-relaxed text-[var(--muted-foreground)]">
            Brainstorm boards need the Brainstorm backend — this server does not expose `/api/brainstorms` yet.
          </p>
        ) : groups.length === 0 ? (
          <div className="flex flex-col items-start gap-2 px-2 py-4">
            <p className="text-xs text-[var(--muted-foreground)]">
              {mod.search.trim() ? "No boards match your search." : "No boards yet."}
            </p>
            {!mod.search.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="h-3 w-3" />
                <span>Create your first board</span>
              </Button>
            ) : null}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.projectId ?? "__none__"} className="mb-2">
              <div className="flex items-center justify-between px-2 pt-1.5 pb-1">
                <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                  {projectName(group.projectId)}
                </span>
                <span className="text-[10px] text-[var(--subtle-foreground)]">{group.boards.length}</span>
              </div>
              <ul className="flex flex-col gap-0.5">
                {group.boards.map((board) => {
                  const active = board.id === mod.selectedId;
                  return (
                    <li key={board.id}>
                      <div
                        role="button"
                        tabIndex={0}
                        aria-pressed={active}
                        onClick={() => mod.selectBoard(board.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            mod.selectBoard(board.id);
                          }
                        }}
                        className={cn(
                          "group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition",
                          active
                            ? "bg-[var(--state-active)] text-[var(--foreground)]"
                            : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                        )}
                      >
                        <PenTool className="h-3 w-3 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{board.title}</span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--subtle-foreground)]">
                            <span>v{board.version}</span>
                            <span>{board.nodeCount} nodes</span>
                            {board.decisionCount > 0 ? <span>{board.decisionCount} decisions</span> : null}
                            <span>{formatRelativeSeen(board.updatedAt)}</span>
                          </span>
                        </span>
                        {board.threadId ? (
                          <Badge variant="accent" title="Linked thread">
                            <MessageSquare className="h-3 w-3" aria-hidden />
                            thread
                          </Badge>
                        ) : null}
                        <button
                          type="button"
                          aria-label={`Delete ${board.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDelete(board);
                          }}
                          className="shrink-0 rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--destructive-text)] group-hover:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>

      <NewBoardDialog open={createOpen} onClose={() => setCreateOpen(false)} />

      {/* Two-step delete (never window.confirm) */}
      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent title="Delete board?" className="max-w-sm">
          <DialogDescription>
            “{pendingDelete?.title}” and its decisions and tasks will be permanently deleted. This cannot be undone.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(null)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (target) void mod.deleteBoard(target.id);
              }}
            >
              <Trash2 className="h-3 w-3" />
              <span>Delete</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Template-picking create dialog, shared by the nav and the workspace empty state. */
export function NewBoardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mod = useBrainstormModule();
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState<string>("");
  const [templateId, setTemplateId] = useState<BrainstormTemplateId>("ui_shell");

  // Data-driven label: picking a template suggests its matching title.
  const suggestedTitle = BRAINSTORM_TEMPLATES.find((t) => t.id === templateId)?.label ?? "New Board";
  const effectiveTitle = title.trim() || suggestedTitle;

  const create = async () => {
    const created = await mod.createBoard({
      title: effectiveTitle,
      projectId: projectId || null,
      templateId,
    });
    if (created) {
      setTitle("");
      onClose();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="New Brainstorm board" className="max-w-md">
        <DialogDescription>
          Sketch a UI wireframe, flowchart, or sequence — compiled to ASCII, Mermaid, or Semantic IR for threads.
        </DialogDescription>
        <div className="mt-3 flex flex-col gap-2.5">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            <span>Title</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={suggestedTitle}
              aria-label="Board title"
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 text-sm text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            <span>Project</span>
            <Select
              value={projectId}
              onValueChange={(v) => setProjectId(typeof v === "string" ? v : "")}
              items={{ "": "No project", ...Object.fromEntries(mod.projects.map((p) => [p.id, p.name])) }}
            >
              <SelectTrigger aria-label="Board project" className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">No project</SelectItem>
                {mod.projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            <span>Template</span>
            <Select
              value={templateId}
              onValueChange={(v) => {
                const next = BRAINSTORM_TEMPLATES.find((t) => t.id === v)?.id;
                if (next) setTemplateId(next);
              }}
              items={toSelectItems(BRAINSTORM_TEMPLATES.map((t) => ({ value: t.id, label: t.label })))}
            >
              <SelectTrigger aria-label="Board template" className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BRAINSTORM_TEMPLATES.map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-[10.5px] text-[var(--subtle-foreground)]">
              {BRAINSTORM_TEMPLATES.find((t) => t.id === templateId)?.hint}
            </span>
          </label>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="default" size="sm" disabled={!effectiveTitle.trim() || mod.creating} onClick={() => void create()}>
            <Plus className="h-3 w-3" />
            <span>{mod.creating ? "Creating…" : "Create board"}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
