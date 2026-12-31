import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Maximize2, MessageSquare, PenTool, Plus, RefreshCw } from "lucide-react";
import {
  api,
  type BrainstormBoardSummary,
  type BrainstormTemplateId,
  type BrainstormUpdateEvent,
} from "../../api.js";
import type { ThemeMode } from "../../lib/prefs.js";
import { BRAINSTORM_TEMPLATES, defaultBrainstormBoardTitle } from "../../lib/brainstormUi.js";
import { cn } from "../../lib/cn.js";
import { Button } from "../ui/button.js";
import { BrainstormSurface } from "../brainstorm/BrainstormSurface.js";

export interface BrainstormTabProps {
  /** Active thread — the tab auto-loads (or 1-click creates) its linked board. */
  threadId: string | null;
  /** Active thread title — inherited as the default name for newly created sketches. */
  threadTitle?: string | null;
  /** Active project id — linked on newly created sketches when present. */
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
 * §6.6): auto-loads the active thread's linked board, 1-click template
 * quick-sketch creation, `<BrainstormSurface variant="compact" />`, and the
 * `Open Full Board` / `Send to Composer` seams.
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
  const [board, setBoard] = useState<BrainstormBoardSummary | null>(null);
  const [view, setView] = useState<TabView>("loading");
  const [creatingTemplate, setCreatingTemplate] = useState<BrainstormTemplateId | null>(null);

  const loadBoard = useCallback(async () => {
    if (!threadId) {
      setBoard(null);
      setView("empty");
      return;
    }
    const res = await api.listBrainstorms({ threadId });
    if (!res.ok) {
      setView("unavailable");
      return;
    }
    // Most recently updated linked board wins (agents may link several).
    const latest = [...res.data.boards].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
    setBoard(latest);
    setView(latest ? "board" : "empty");
  }, [threadId]);

  useEffect(() => {
    let cancelled = false;
    void loadBoard().catch((e: unknown) => {
      if (cancelled) return;
      onError?.(e instanceof Error ? e.message : String(e));
      setView("unavailable");
    });
    return () => {
      cancelled = true;
    };
  }, [loadBoard, refreshTick]);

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
      setBoard({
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
      });
      setView("board");
    } catch (e: unknown) {
      onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setCreatingTemplate(null);
    }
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
        threadId === null ? (
          <PanelState
            icon={<MessageSquare className="h-5 w-5" aria-hidden />}
            message="Open a thread to sketch beside the live chat."
          />
        ) : (
          <QuickSketchPicker
            disabledId={creatingTemplate}
            threadTitle={threadTitle}
            projectName={projectName}
            onCreate={(t) => void createQuickSketch(t)}
          />
        )
      ) : board ? (
        <>
          <BrainstormSurface
            key={board.id}
            boardId={board.id}
            variant="compact"
            theme={theme}
            refreshTick={refreshTick}
            lastUpdate={lastUpdate}
            onOpenFullBoard={onOpenFullBoard}
            onSendToComposer={onSendToComposer}
            onError={onError}
          />
          <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border-hairline)] px-2 py-1">
            <Button variant="ghost" size="xs" onClick={() => setView("empty")}>
              <Plus className="h-3 w-3" />
              <span>New Sketch</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto"
              onClick={() => void loadBoard()}
              aria-label="Refresh board lookup"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Refresh</span>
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

/** 1-click starter templates — zero blank-canvas friction (blueprint §1). */
function QuickSketchPicker({
  disabledId,
  threadTitle,
  projectName,
  onCreate,
}: {
  disabledId: BrainstormTemplateId | null;
  threadTitle?: string | null;
  projectName?: string | null;
  onCreate: (templateId: BrainstormTemplateId) => void;
}) {
  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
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
  );
}
