import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MessageSquare, PenTool, Plus, RefreshCw } from "lucide-react";
import {
  api,
  type BrainstormBoardSummary,
  type BrainstormTemplateId,
  type BrainstormUpdateEvent,
} from "../../api.js";
import type { ThemeMode } from "../../lib/prefs.js";
import {
  BRAINSTORM_TEMPLATES,
  defaultBrainstormBoardTitle,
  partitionBrainstormBoards,
} from "../../lib/brainstormUi.js";
import { cn } from "../../lib/cn.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { BrainstormSurface } from "../brainstorm/BrainstormSurface.js";

export interface BrainstormTabProps {
  /** Active thread — the tab auto-loads (or 1-click creates) its linked board. */
  threadId: string | null;
  /** Active thread title — inherited as the default name for newly created sketches. */
  threadTitle?: string | null;
  /** Active project id — linked on newly created sketches and used to list project-level boards. */
  projectId?: string | null;
  /** Active project name — shown subtly in the quick-sketch picker. */
  projectName?: string | null;
  theme: ThemeMode;
  /** WS `brainstormTick` — refreshes the board lookup live. */
  refreshTick?: number;
  lastUpdate?: BrainstormUpdateEvent | null;
  /** Jump into the standalone Brainstorm module ("Open Full Board"). */
  onOpenFullBoard?: (boardId: string) => void;
  /** Compiled-content injection into the thread composer ("Send to Composer"). */
  onSendToComposer?: (text: string) => void;
  onError?: (message: string) => void;
}

type TabView = "loading" | "unavailable" | "empty" | "board";

/**
 * Surface 2 — Thread Right Panel `brainstorm` tab (dual-surface blueprint
 * §6.6 + mcp-brainstorm-thread-bridge-blueprint §5): loads both thread-linked
 * boards and project-level sketches, offers a compact board switcher, 1-click
 * template quick-sketch creation, and `<BrainstormSurface variant="compact" />`.
 */
export function BrainstormTab({
  threadId,
  threadTitle = null,
  projectId = null,
  projectName = null,
  theme,
  refreshTick = 0,
  lastUpdate,
  onOpenFullBoard,
  onSendToComposer,
  onError,
}: BrainstormTabProps) {
  const [threadBoards, setThreadBoards] = useState<BrainstormBoardSummary[]>([]);
  const [projectBoards, setProjectBoards] = useState<BrainstormBoardSummary[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [view, setView] = useState<TabView>("loading");
  const [creatingTemplate, setCreatingTemplate] = useState<BrainstormTemplateId | null>(null);

  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedBoardId;
  const viewRef = useRef<TabView>("loading");
  viewRef.current = view;

  const { threadBoards: linkedBoards, projectBoards: otherProjectBoards, allBoards } = useMemo(
    () => partitionBrainstormBoards(threadBoards, projectBoards, threadId),
    [threadBoards, projectBoards, threadId],
  );

  const activeBoard = useMemo(
    () => allBoards.find((b) => b.id === selectedBoardId) ?? null,
    [allBoards, selectedBoardId],
  );

  const selectItems = useMemo(
    () =>
      toSelectItems(
        allBoards.map((b) => ({
          value: b.id,
          label: b.title,
        })),
      ),
    [allBoards],
  );

  const loadBoards = useCallback(async () => {
    if (!threadId && !projectId) {
      setThreadBoards([]);
      setProjectBoards([]);
      setSelectedBoardId(null);
      setView("empty");
      return;
    }

    const [threadRes, projectRes] = await Promise.all([
      threadId ? api.listBrainstorms({ threadId }) : Promise.resolve(null),
      projectId ? api.listBrainstorms({ projectId }) : Promise.resolve(null),
    ]);

    if ((threadRes && !threadRes.ok) || (projectRes && !projectRes.ok)) {
      setView("unavailable");
      return;
    }

    const nextThread = threadRes?.ok ? threadRes.data.boards : [];
    const nextProject = projectRes?.ok ? projectRes.data.boards : [];
    const partitioned = partitionBrainstormBoards(nextThread, nextProject, threadId);

    setThreadBoards(partitioned.threadBoards);
    setProjectBoards(partitioned.projectBoards);

    const currentId = selectedIdRef.current;
    const stillExists = currentId ? partitioned.allBoards.some((b) => b.id === currentId) : false;

    if (stillExists && currentId) {
      if (viewRef.current === "loading") setView("board");
      return;
    }

    const defaultThreadBoard = partitioned.threadBoards[0] ?? null;
    if (defaultThreadBoard) {
      setSelectedBoardId(defaultThreadBoard.id);
      setView("board");
    } else {
      // No thread-linked board: show the picker so project sketches are 1 click away.
      setSelectedBoardId(null);
      setView("empty");
    }
  }, [threadId, projectId]);

  useEffect(() => {
    let cancelled = false;
    void loadBoards().catch((e: unknown) => {
      if (cancelled) return;
      onError?.(e instanceof Error ? e.message : String(e));
      setView("unavailable");
    });
    return () => {
      cancelled = true;
    };
  }, [loadBoards, refreshTick]);

  const createQuickSketch = async (templateId: BrainstormTemplateId) => {
    if (!threadId || creatingTemplate) return;
    setCreatingTemplate(templateId);
    try {
      const label = BRAINSTORM_TEMPLATES.find((t) => t.id === templateId)?.label ?? "Quick";
      const res = await api.createBrainstorm({
        title: defaultBrainstormBoardTitle(threadTitle, label),
        threadId,
        templateId,
        ...(projectId ? { projectId } : {}),
      });
      const b = res.board;
      const summary: BrainstormBoardSummary = {
        id: b.id,
        projectId: b.projectId,
        threadId: b.threadId,
        title: b.title,
        nodeCount: 0,
        edgeCount: 0,
        decisionCount: 0,
        taskCount: 0,
        version: b.version,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      };
      setThreadBoards((prev) => [summary, ...prev.filter((item) => item.id !== summary.id)]);
      setSelectedBoardId(summary.id);
      setView("board");
    } catch (e: unknown) {
      onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setCreatingTemplate(null);
    }
  };

  const openBoard = (boardId: string) => {
    setSelectedBoardId(boardId);
    setView("board");
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {view === "loading" ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[var(--muted-foreground)]">Loading…</div>
      ) : view === "unavailable" ? (
        <PanelState
          icon={<PenTool className="h-5 w-5" aria-hidden />}
          message="Brainstorm needs the Brainstorm backend — this server does not expose `/api/brainstorms` yet."
        />
      ) : view === "empty" ? (
        threadId === null && otherProjectBoards.length === 0 ? (
          <PanelState
            icon={<MessageSquare className="h-5 w-5" aria-hidden />}
            message="Open a thread to sketch beside the live chat."
          />
        ) : (
          <QuickSketchPicker
            disabledId={creatingTemplate}
            canCreate={threadId !== null}
            threadTitle={threadTitle}
            projectName={projectName}
            linkedBoards={linkedBoards}
            projectBoards={otherProjectBoards}
            onSelectBoard={openBoard}
            onCreate={(t) => void createQuickSketch(t)}
          />
        )
      ) : activeBoard ? (
        <>
          <BrainstormSurface
            key={activeBoard.id}
            boardId={activeBoard.id}
            variant="compact"
            theme={theme}
            refreshTick={refreshTick}
            lastUpdate={lastUpdate}
            onOpenFullBoard={onOpenFullBoard}
            onSendToComposer={onSendToComposer}
            onError={onError}
          />
          <div className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-hairline)] px-2 py-1">
            {allBoards.length > 0 ? (
              <Select
                value={activeBoard.id}
                onValueChange={(value) => {
                  if (value === "__new__") {
                    setView("empty");
                    return;
                  }
                  if (value) openBoard(value);
                }}
                items={selectItems}
              >
                <SelectTrigger aria-label="Switch brainstorm board" className="h-6 min-w-0 flex-1 px-2 py-0 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {linkedBoards.length > 0 ? (
                    <SelectGroup>
                      <SelectLabel>Linked to this thread</SelectLabel>
                      {linkedBoards.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ) : null}
                  {otherProjectBoards.length > 0 ? (
                    <SelectGroup>
                      <SelectLabel>Project sketches</SelectLabel>
                      {otherProjectBoards.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ) : null}
                  {threadId ? (
                    <SelectGroup>
                      <SelectItem value="__new__">+ New Sketch</SelectItem>
                    </SelectGroup>
                  ) : null}
                </SelectContent>
              </Select>
            ) : null}
            {threadId ? (
              <Button variant="ghost" size="xs" onClick={() => setView("empty")}>
                <Plus className="h-3 w-3" />
                <span>New</span>
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              onClick={() => void loadBoards()}
              aria-label="Refresh board lookup"
              title="Refresh boards"
            >
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function PanelState({ icon, message }: { icon: ReactNode; message: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
      <span className="text-[var(--subtle-foreground)]">{icon}</span>
      <p className="max-w-[260px] text-xs leading-relaxed text-[var(--muted-foreground)]">{message}</p>
    </div>
  );
}

/** Board picker (thread-linked + project sketches) and 1-click starter templates. */
function QuickSketchPicker({
  disabledId,
  canCreate,
  threadTitle,
  projectName,
  linkedBoards,
  projectBoards,
  onSelectBoard,
  onCreate,
}: {
  disabledId: BrainstormTemplateId | null;
  canCreate: boolean;
  threadTitle?: string | null;
  projectName?: string | null;
  linkedBoards: BrainstormBoardSummary[];
  projectBoards: BrainstormBoardSummary[];
  onSelectBoard: (boardId: string) => void;
  onCreate: (templateId: BrainstormTemplateId) => void;
}) {
  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
      {linkedBoards.length > 0 ? (
        <BoardPickerSection title="Linked to this thread" boards={linkedBoards} onSelect={onSelectBoard} />
      ) : null}
      {projectBoards.length > 0 ? (
        <BoardPickerSection
          title={projectName ? `Project sketches · ${projectName}` : "Project sketches"}
          boards={projectBoards}
          showLinkKind
          onSelect={onSelectBoard}
        />
      ) : null}
      {canCreate ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <PenTool className="h-3.5 w-3.5 text-[var(--subtle-foreground)]" aria-hidden />
            <p className="text-xs font-semibold text-[var(--foreground)]">New quick sketch</p>
          </div>
          {threadTitle || projectName ? (
            <p className="truncate text-[10.5px] text-[var(--subtle-foreground)]">
              {[projectName, threadTitle].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
            Starts a board linked to this thread — wireframe a UI or draft a flow right beside the chat, then send the
            compiled sketch into the composer.
          </p>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {BRAINSTORM_TEMPLATES.map((t) => (
              <button
                key={t.id}
                type="button"
                disabled={disabledId !== null}
                onClick={() => onCreate(t.id)}
                className={cn(
                  "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-left transition hover:border-[var(--ring)] hover:bg-[var(--state-hover)] disabled:pointer-events-none disabled:opacity-40",
                )}
              >
                <span className="text-xs font-medium text-[var(--foreground)]">
                  {disabledId === t.id ? "Creating…" : t.label}
                </span>
                <span className="text-[10.5px] text-[var(--subtle-foreground)]">{t.hint}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BoardPickerSection({
  title,
  boards,
  showLinkKind = false,
  onSelect,
}: {
  title: string;
  boards: BrainstormBoardSummary[];
  showLinkKind?: boolean;
  onSelect: (boardId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[10.5px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">{title}</p>
      <div className="flex flex-col gap-1">
        {boards.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => onSelect(b.id)}
            className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-left transition hover:border-[var(--ring)] hover:bg-[var(--state-hover)]"
          >
            <span className="min-w-0 truncate text-xs font-medium text-[var(--foreground)]">{b.title}</span>
            {showLinkKind ? (
              <Badge variant="muted" className="shrink-0 text-[10px]">
                {b.threadId ? "Other thread" : "Standalone"}
              </Badge>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}
