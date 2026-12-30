import { ExternalLink, MessageSquare, PenTool, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { formatRelativeSeen } from "../../../lib/mobile.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../../ui/dialog.js";
import { BrainstormSurface } from "../../brainstorm/BrainstormSurface.js";
import { BrainstormModuleProvider, useBrainstormModule } from "./BrainstormModuleContext.js";
import { BrainstormNav, NewBoardDialog } from "./BrainstormNav.js";

/**
 * Surface 1 — standalone `Brainstorm` module (dual-surface blueprint §6.5):
 * Nav (boards grouped by project) + Workspace (the one shared
 * `<BrainstormSurface />` in `full` variant) + Sub Actions inspector, all
 * sharing module state through `wrapSlots`.
 */
export function BrainstormWorkspaceSlot() {
  const mod = useBrainstormModule();
  const [createOpen, setCreateOpen] = useState(false);
  const theme = mod.theme;

  if (!mod.selected) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-6 text-center">
        <PenTool className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <div>
          <p className="text-sm font-semibold text-[var(--foreground)]">No board selected</p>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--muted-foreground)]">
            {mod.unavailable
              ? "This server does not expose the Brainstorm backend yet."
              : mod.loading
                ? "Loading boards…"
                : "Pick a board from the list, or sketch a fresh UI wireframe, flowchart, or sequence."}
          </p>
        </div>
        {!mod.unavailable && !mod.loading ? (
          <Button variant="default" size="md" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            <span>New Board</span>
          </Button>
        ) : null}
        <NewBoardDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <BrainstormSurface
        key={mod.selected.id}
        boardId={mod.selected.id}
        variant="full"
        theme={theme}
        onOpenThread={mod.openThread}
        onError={mod.onError}
      />
    </div>
  );
}

/** Board inspector for the Sub Actions column: metadata + linked-thread jump + delete. */
export function BrainstormSubActionsSlot() {
  const mod = useBrainstormModule();
  const [pendingDelete, setPendingDelete] = useState(false);
  const board = mod.selected;

  if (!board) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        Select a board to inspect it.
      </div>
    );
  }

  const project = board.projectId ? mod.projects.find((p) => p.id === board.projectId) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--background)]">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-3">
        <PenTool className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        <span className="min-w-0 truncate text-[13px] font-semibold tracking-tight text-[var(--foreground)]">
          {board.title}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <dl className="space-y-2 text-xs">
          <MetaRow label="Project" value={project?.name ?? "No project"} />
          <MetaRow label="Version" value={`v${board.version}`} />
          <MetaRow label="Nodes / edges" value={`${board.nodeCount} / ${board.edgeCount}`} />
          <MetaRow label="Decisions" value={String(board.decisionCount)} />
          <MetaRow label="Tasks" value={String(board.taskCount)} />
          <MetaRow label="Updated" value={formatRelativeSeen(board.updatedAt)} />
        </dl>

        {board.threadId ? (
          <Button variant="secondary" size="sm" onClick={() => mod.openThread(board.threadId!)}>
            <MessageSquare className="h-3 w-3" />
            <span>Open linked thread</span>
            <ExternalLink className="h-3 w-3" />
          </Button>
        ) : (
          <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
            This board is standalone — create a linked sketch from a thread's Brainstorm panel to jump between both surfaces.
          </p>
        )}

        <div className="mt-auto flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => setPendingDelete(true)}>
            <Trash2 className="h-3 w-3" />
            <span>Delete board</span>
          </Button>
        </div>
      </div>

      <Dialog open={pendingDelete} onOpenChange={(open) => { if (!open) setPendingDelete(false); }}>
        <DialogContent title="Delete board?" className="max-w-sm">
          <DialogDescription>
            “{board.title}” and its decisions and tasks will be permanently deleted. This cannot be undone.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(false)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              onClick={() => {
                setPendingDelete(false);
                void mod.deleteBoard(board.id);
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

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-[var(--subtle-foreground)]">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium text-[var(--foreground)]" title={value}>
        {value}
      </dd>
    </div>
  );
}
