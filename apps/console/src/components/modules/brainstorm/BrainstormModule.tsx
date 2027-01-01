import { ExternalLink, Info, MessageSquare, PenTool, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { cn } from "../../../lib/cn.js";
import { formatRelativeSeen } from "../../../lib/mobile.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../../ui/dialog.js";
import { BrainstormSurface } from "../../brainstorm/BrainstormSurface.js";
import { ParallelChatTab } from "../../panel/ParallelChatTab.js";
import { BrainstormModuleProvider, useBrainstormModule } from "./BrainstormModuleContext.js";
import { BrainstormNav, NewBoardDialog } from "./BrainstormNav.js";

/**
 * Surface 1 — standalone `Brainstorm` module (dual-surface blueprint §6.5):
 * Nav (boards grouped by project) + Workspace (the one shared
 * `<BrainstormSurface />` in `full` variant) + Sub Actions inspector
 * (`Thread` + `Details`), all sharing module state through `wrapSlots`.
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
        onOpenThread={mod.openPanelThread}
        onError={mod.onError}
      />
    </div>
  );
}

/**
 * Right-panel slot for the Brainstorm module:
 * - **Thread**: renders the worked sketch's linked thread inline via the
 *   shared `ParallelChatTab` (zero duplicated chat UI), with an explicit
 *   "Open full thread" jump button.
 * - **Details**: metadata rows, linked-thread controls, and two-step Delete.
 */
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
  const activeThreadId = mod.panelThreadId ?? board.threadId ?? null;
  const hasProfiles = mod.profiles.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--background)]">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2">
        <div className="flex items-center gap-0.5 rounded-md bg-[var(--surface-raised)] p-0.5">
          <button
            type="button"
            onClick={() => mod.setActivePanelTab("thread")}
            className={cn(
              "flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition",
              mod.activePanelTab === "thread"
                ? "bg-[var(--state-active)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <MessageSquare className="h-3 w-3" aria-hidden />
            <span>Thread</span>
          </button>
          <button
            type="button"
            onClick={() => mod.setActivePanelTab("details")}
            className={cn(
              "flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition",
              mod.activePanelTab === "details"
                ? "bg-[var(--state-active)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <Info className="h-3 w-3" aria-hidden />
            <span>Details</span>
          </button>
        </div>

        <span className="min-w-0 flex-1 truncate px-1.5 text-[11.5px] font-medium text-[var(--subtle-foreground)]" title={board.title}>
          {board.title}
        </span>

        {mod.activePanelTab === "thread" && activeThreadId ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => mod.openThread(activeThreadId)}
            aria-label="Open full thread"
            title="Open full thread"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {mod.activePanelTab === "thread" ? (
        activeThreadId ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <ParallelChatTab
              threadId={activeThreadId}
              threads={mod.threads}
              projects={mod.projects}
              profiles={mod.profiles}
              discoveries={mod.discoveries}
              discoverLoading={mod.discoverLoading}
              gitStatuses={mod.gitStatuses}
              onSelectThread={mod.openPanelThread}
              onCreateParallel={() => {
                void mod.createLinkedThread(board);
              }}
              onEnsureDiscovered={() => {
                /* shell discovery cache is refreshed from Settings / Chat */
              }}
              onError={(m) => mod.onError?.(m)}
              onOpenThread={mod.openPanelThread}
              {...(mod.onOpenFileInPanel ? { onOpenFileInPanel: mod.onOpenFileInPanel } : {})}
            />
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <MessageSquare className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden />
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--foreground)]">No linked thread</p>
              <p className="max-w-[240px] text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                This sketch is standalone. Start a thread linked to this board to collaborate right beside the canvas.
              </p>
            </div>
            {hasProfiles ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={mod.creatingThread}
                onClick={() => {
                  void mod.createLinkedThread(board);
                }}
              >
                <Plus className="h-3 w-3" />
                <span>{mod.creatingThread ? "Starting…" : "Start linked thread"}</span>
              </Button>
            ) : null}
          </div>
        )
      ) : (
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
            <div className="flex flex-col gap-1.5">
              <Button variant="secondary" size="sm" onClick={() => mod.openPanelThread(board.threadId!)}>
                <MessageSquare className="h-3 w-3" />
                <span>Show thread in panel</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => mod.openThread(board.threadId!)}>
                <ExternalLink className="h-3 w-3" />
                <span>Open full thread</span>
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
                This board is standalone — start a linked thread here or create a quick sketch from a thread's Brainstorm panel.
              </p>
              {hasProfiles ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={mod.creatingThread}
                  onClick={() => {
                    void mod.createLinkedThread(board);
                  }}
                >
                  <Plus className="h-3 w-3" />
                  <span>{mod.creatingThread ? "Starting…" : "Start linked thread"}</span>
                </Button>
              ) : null}
            </div>
          )}

          <div className="mt-auto flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(true)}>
              <Trash2 className="h-3 w-3" />
              <span>Delete board</span>
            </Button>
          </div>
        </div>
      )}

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
