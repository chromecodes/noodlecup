import { useCallback, useEffect, useRef, useState } from "react";
import {
  CalendarClock,
  CalendarCheck,
  Check,
  CheckCircle2,
  CircleDot,
  ExternalLink,
  GitBranch,
  ListChecks,
  Maximize2,
  PenTool,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  api,
  ApiError,
  type BrainstormBoardDetail,
  type BrainstormCompiledView,
  type BrainstormCompileFormat,
  type BrainstormDecisionRecord,
  type BrainstormTaskRecord,
} from "../../api.js";
import type { ThemeMode } from "../../lib/prefs.js";
import { isLightThemeMode } from "../../lib/prefs.js";
import { formatRelativeSeen } from "../../lib/mobile.js";
import {
  BRAINSTORM_COMPILE_FORMATS,
  compileSendText,
  datetimeLocalToEpochMs,
  decisionStatusTone,
  epochToDatetimeLocal,
  formatTokenRange,
  taskStatusTone,
} from "../../lib/brainstormUi.js";
import { cn } from "../../lib/cn.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
} from "../ui/dialog.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { CopyButton } from "../CopyButton.js";
import { detectTimeZone } from "../../lib/calendar.js";
import { BrainstormCanvasAdapter } from "./BrainstormCanvasAdapter.js";

/** Autosave debounce — fast enough to feel live, slow enough to batch strokes. */
const AUTOSAVE_DEBOUNCE_MS = 900;

export interface BrainstormSurfaceProps {
  boardId: string;
  variant: "full" | "compact";
  /** Shell theme mode — Excalidraw chrome follows `isLightThemeMode`. */
  theme: ThemeMode;
  /** WS `brainstormTick` — bumps on every brainstorm mutation anywhere. */
  refreshTick?: number;
  /** Last `brainstorm_updated` payload — surfaces pulse on their own board only. */
  lastUpdate?: { boardId: string; version: number; updatedAt: number } | null;
  /** Jump to the board's linked thread (full surface header). */
  onOpenThread?: (threadId: string) => void;
  /** Jump into the standalone Brainstorm module (compact surface header). */
  onOpenFullBoard?: (boardId: string) => void;
  /** Compiled-content injection (thread composer). Absent → button hidden. */
  onSendToComposer?: (text: string) => void;
  /** Workspace error sink. */
  onError?: (message: string) => void;
  className?: string;
}

type SurfaceTab = "canvas" | "decisions" | "compile";

type LoadState = "loading" | "ready" | "unavailable";

const DECISION_STATUS_OPTIONS = [
  { value: "open", label: "Open" },
  { value: "accepted", label: "Accepted" },
  { value: "rejected", label: "Rejected" },
] as const;

const TASK_STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "scheduled", label: "Scheduled" },
  { value: "done", label: "Done" },
] as const;

/**
 * The ONE shared Brainstorm surface (blueprint §2.3): canvas + decisions log
 * + compile/tasks, reused by the standalone module (`variant="full"`) and the
 * thread right-panel companion (`variant="compact"`). Debounced autosave with
 * optimistic `expectedVersion`, a clean 409 Reload banner (never silently
 * clobbering agent edits), and a live "Agent updated" pulse on WS events.
 */
export function BrainstormSurface({
  boardId,
  variant,
  theme,
  refreshTick = 0,
  lastUpdate = null,
  onOpenThread,
  onOpenFullBoard,
  onSendToComposer,
  onError,
  className,
}: BrainstormSurfaceProps) {
  const [detail, setDetail] = useState<BrainstormBoardDetail | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [tab, setTab] = useState<SurfaceTab>("canvas");

  // Canvas scene state (single source of truth while mounted).
  const [scene, setScene] = useState<string | null>(null);
  const [sceneEpoch, setSceneEpoch] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "error">("idle");
  const [conflict, setConflict] = useState(false);
  const [remoteUpdated, setRemoteUpdated] = useState(false);
  const savedSceneRef = useRef<string | null>(null);
  const versionRef = useRef(1);
  /** Our own last successful save — its WS echo must not pulse "Agent updated". */
  const ownUpdateRef = useRef<{ version: number; updatedAt: number } | null>(null);
  const pendingSceneRef = useRef<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sceneRef = useRef<string | null>(null);
  sceneRef.current = scene;

  const reportError = useCallback(
    (e: unknown) => {
      onError?.(
        e instanceof ApiError && typeof e.json?.error === "string" && e.json.error.length > 0
          ? e.json.error
          : e instanceof Error
            ? e.message
            : String(e),
      );
    },
    [onError],
  );

  /** Apply a freshly fetched board as the displayed scene (canvas remount). */
  const applyRemoteScene = useCallback((boardSceneJson: string, version: number) => {
    savedSceneRef.current = boardSceneJson;
    versionRef.current = version;
    setScene(boardSceneJson);
    setSceneEpoch((e) => e + 1);
    setDirty(false);
    setConflict(false);
    setRemoteUpdated(false);
  }, []);

  const load = useCallback(async () => {
    const res = await api.getBrainstorm(boardId);
    if (!res.ok) {
      setLoadState("unavailable");
      return;
    }
    const next = res.data;
    setLoadState("ready");
    setDetail(next);
    const changed = next.board.version !== versionRef.current || savedSceneRef.current === null;
    if (changed && sceneRef.current !== next.board.sceneJson) {
      if (sceneRef.current !== null && sceneRef.current !== savedSceneRef.current) {
        // Unsaved local edits — never clobber; offer a clean reload instead.
        setRemoteUpdated(true);
        versionRef.current = next.board.version;
      } else {
        applyRemoteScene(next.board.sceneJson, next.board.version);
      }
    }
  }, [boardId, applyRemoteScene]);

  // Initial load + WS-driven refresh (decisions/tasks always refresh; the
  // scene itself only swaps when the user has no unsaved edits).
  useEffect(() => {
    let cancelled = false;
    void load().catch(() => {
      if (!cancelled) setLoadState("unavailable");
    });
    return () => {
      cancelled = true;
    };
  }, [load, refreshTick]);

  // Transient "Agent updated" pulse for THIS board (blueprint §6.4) —
  // suppressed for our own save echoes via `ownUpdateRef`.
  const [pulse, setPulse] = useState(false);
  const lastHandledUpdateRef = useRef<string | null>(null);
  useEffect(() => {
    if (!lastUpdate || lastUpdate.boardId !== boardId) return;
    const key = `${lastUpdate.updatedAt}:${lastUpdate.version}`;
    if (lastHandledUpdateRef.current === key) return;
    const own = ownUpdateRef.current;
    if (own && own.version === lastUpdate.version && own.updatedAt === lastUpdate.updatedAt) return;
    lastHandledUpdateRef.current = key;
    setPulse(true);
    const timer = setTimeout(() => setPulse(false), 2600);
    return () => clearTimeout(timer);
  }, [lastUpdate, boardId]);

  // Debounced autosave with optimistic concurrency (409 → clean banner).
  const flushSave = useCallback(async () => {
    const json = pendingSceneRef.current;
    if (!json || json === savedSceneRef.current) return;
    setSaveState("saving");
    try {
      const res = await api.patchBrainstorm(boardId, {
        sceneJson: json,
        expectedVersion: versionRef.current,
      });
      savedSceneRef.current = json;
      versionRef.current = res.board.version;
      ownUpdateRef.current = { version: res.board.version, updatedAt: res.board.updatedAt };
      setDirty(false);
      setSaveState("idle");
      setConflict(false);
      setDetail((cur) => (cur ? { ...cur, board: res.board } : cur));
      // User kept drawing while the request was in flight → go again.
      if (pendingSceneRef.current !== json) {
        saveTimerRef.current = setTimeout(() => void flushSave(), AUTOSAVE_DEBOUNCE_MS);
      }
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setSaveState("error");
        return;
      }
      setSaveState("error");
      reportError(e);
    }
  }, [boardId, reportError]);

  const handleCanvasChange = useCallback(
    (json: string) => {
      pendingSceneRef.current = json;
      setScene(json);
      setDirty(true);
      setRemoteUpdated(false);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => void flushSave(), AUTOSAVE_DEBOUNCE_MS);
    },
    [flushSave],
  );

  // Never persist stale strokes after unmount.
  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    },
    [],
  );

  // ---- Decisions & tasks mutations ----
  const [decisions, setDecisions] = useState<BrainstormDecisionRecord[]>([]);
  const [tasks, setTasks] = useState<BrainstormTaskRecord[]>([]);
  useEffect(() => {
    if (!detail) return;
    setDecisions(detail.decisions);
    setTasks(detail.tasks);
  }, [detail]);

  const mutate = useCallback(
    async (action: () => Promise<unknown>) => {
      try {
        await action();
        await load();
        return true;
      } catch (e: unknown) {
        reportError(e);
        return false;
      }
    },
    [load, reportError],
  );

  if (loadState === "loading") {
    return (
      <div className={cn("flex h-full min-h-0 items-center justify-center text-xs text-[var(--muted-foreground)]", className)}>
        Loading board…
      </div>
    );
  }
  if (loadState === "unavailable" || !detail) {
    return (
      <div className={cn("flex h-full min-h-0 flex-col items-center justify-center gap-3 px-6 text-center", className)}>
        <PenTool className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="max-w-xs text-xs leading-relaxed text-[var(--muted-foreground)]">
          Board unavailable — it may have been deleted, or this server does not support Brainstorm yet.
        </p>
        <Button variant="outline" size="sm" onClick={() => { setLoadState("loading"); void load(); }}>
          <RefreshCw className="h-3 w-3" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }

  const board = detail.board;

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden", className)}>
      {/* Header: title + version + save state + live pulse */}
      <div
        className={cn(
          "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border-hairline)]",
          variant === "full" ? "px-3 py-2" : "px-2 py-1.5",
        )}
      >
        <span className={cn("min-w-0 truncate font-semibold tracking-tight text-[var(--foreground)]", variant === "full" ? "text-sm" : "text-[13px]")}>
          {board.title}
        </span>
        <Badge variant="outline">v{board.version}</Badge>
        {dirty ? (
          <Badge variant={saveState === "error" ? "destructive" : "warning"}>
            {saveState === "saving" ? "Saving…" : saveState === "error" ? "Save failed" : "Unsaved edits"}
          </Badge>
        ) : (
          <Badge variant="muted">Saved</Badge>
        )}
        {pulse ? (
          <span className="inline-flex items-center gap-1 rounded bg-[color-mix(in_oklch,var(--success)_14%,transparent)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--success)]">
            <Radio className="h-3 w-3" aria-hidden />
            Agent updated
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1.5">
          {onOpenFullBoard ? (
            <Button variant="ghost" size="xs" onClick={() => onOpenFullBoard(board.id)}>
              <Maximize2 className="h-3 w-3" />
              <span>Open Full Board</span>
            </Button>
          ) : null}
          {onOpenThread && board.threadId ? (
            <Button variant="ghost" size="xs" onClick={() => onOpenThread(board.threadId!)}>
              <ExternalLink className="h-3 w-3" />
              <span>Open Thread</span>
            </Button>
          ) : null}
        </span>
      </div>

      {/* Conflict banner: 409 from a concurrent agent/human edit — reload, never clobber */}
      {conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-3 py-1.5 text-xs text-[var(--destructive-text)]">
          <span className="flex-1">
            This board changed elsewhere (now v{versionRef.current + 1}+). Reload to get the latest — your unsaved strokes are kept until then.
          </span>
          <Button
            variant="destructiveSolid"
            size="xs"
            onClick={() => {
              setLoadState("loading");
              void load();
            }}
          >
            <RefreshCw className="h-3 w-3" />
            <span>Reload</span>
          </Button>
        </div>
      ) : null}

      {/* Remote update banner (only with unsaved local edits; clean state auto-applies) */}
      {remoteUpdated && !conflict ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-warning)] px-3 py-1.5 text-xs text-[var(--warning-text)]">
          <span className="flex-1">An agent updated this board while you have unsaved edits.</span>
          <Button variant="outline" size="xs" onClick={() => { setLoadState("loading"); void load(); }}>
            <RefreshCw className="h-3 w-3" />
            <span>Reload latest</span>
          </Button>
        </div>
      ) : null}

      {/* Inner tabs */}
      <div className="flex shrink-0 items-center gap-0.5 border-b border-[var(--border-hairline)] px-2 py-1">
        {(
          [
            { id: "canvas", label: "Canvas", icon: PenTool },
            { id: "decisions", label: "Decisions", icon: GitBranch, count: decisions.length },
            { id: "compile", label: "Compile & Tasks", icon: ListChecks, count: tasks.length },
          ] as ReadonlyArray<{ id: SurfaceTab; label: string; icon: typeof PenTool; count?: number }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            aria-pressed={tab === t.id}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition",
              tab === t.id
                ? "bg-[var(--state-active)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
            )}
          >
            <t.icon className="h-3 w-3" aria-hidden />
            <span>{t.label}</span>
            {t.count !== undefined && t.count > 0 ? (
              <span className="rounded px-1 text-[10px] text-[var(--subtle-foreground)]">{t.count}</span>
            ) : null}
          </button>
        ))}
      </div>

      {/* Body */}
      {tab === "canvas" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <BrainstormCanvasAdapter
            sceneKey={`${boardId}:${sceneEpoch}`}
            sceneJson={scene ?? board.sceneJson}
            theme={isLightThemeMode(theme) ? "light" : "dark"}
            onChange={handleCanvasChange}
          />
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-3 py-1 text-[10.5px] text-[var(--subtle-foreground)]">
            <span>Autosaves with version check · updated {formatRelativeSeen(board.updatedAt)}</span>
            <span>{detail.decisions.length} decisions · {detail.tasks.length} tasks</span>
          </div>
        </div>
      ) : tab === "decisions" ? (
        <DecisionsTab boardId={boardId} decisions={decisions} onMutate={mutate} compact={variant === "compact"} />
      ) : (
        <CompileTasksTab
          board={board}
          tasks={tasks}
          compact={variant === "compact"}
          onMutate={mutate}
          onSendToComposer={onSendToComposer}
          onError={reportError}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Decisions tab — open / accepted / rejected lifecycle log
// ---------------------------------------------------------------------------

function DecisionsTab({
  boardId,
  decisions,
  onMutate,
  compact,
}: {
  boardId: string;
  decisions: BrainstormDecisionRecord[];
  onMutate: (action: () => Promise<unknown>) => Promise<boolean>;
  compact: boolean;
}) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BrainstormDecisionRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BrainstormDecisionRecord | null>(null);

  const add = async () => {
    const trimmed = title.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    const ok = await onMutate(() => api.createBrainstormDecision(boardId, { title: trimmed }));
    setAdding(false);
    if (ok) setTitle("");
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto", compact ? "p-2" : "p-3")}>
      {/* Add decision */}
      <form
        className="flex flex-wrap items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Log a decision…"
          aria-label="Decision title"
          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        />
        <Button type="submit" variant="default" size="sm" disabled={!title.trim() || adding}>
          <Plus className="h-3 w-3" />
          <span>Add</span>
        </Button>
      </form>

      {decisions.length === 0 ? (
        <p className="px-1 py-6 text-center text-xs text-[var(--muted-foreground)]">
          No decisions logged yet — record the “why” behind the sketch.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {decisions.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
            >
              <Badge variant={decisionStatusTone(d.status)}>
                {d.status === "accepted" ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : d.status === "rejected" ? <XCircle className="h-3 w-3" aria-hidden /> : <CircleDot className="h-3 w-3" aria-hidden />}
                {d.status}
              </Badge>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-[var(--foreground)]">{d.title}</p>
                {d.rationale ? (
                  <p className="mt-0.5 whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--muted-foreground)]">{d.rationale}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Select
                  value={d.status}
                  onValueChange={(v) => {
                    const next = DECISION_STATUS_OPTIONS.find((o) => o.value === v)?.value;
                    if (next) void onMutate(() => api.patchBrainstormDecision(boardId, d.id, { status: next }));
                  }}
                  items={toSelectItems(DECISION_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                >
                  <SelectTrigger aria-label={`Status of ${d.title}`} className="h-6 w-24 px-1.5 text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DECISION_STATUS_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${d.title}`} onClick={() => setEditing(d)}>
                  <PenTool className="h-3 w-3" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${d.title}`} onClick={() => setPendingDelete(d)}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Edit dialog */}
      {editing ? (
        <DecisionEditDialog
          decision={editing}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            void onMutate(() => api.patchBrainstormDecision(boardId, editing.id, patch)).then((ok) => {
              if (ok) setEditing(null);
            });
          }}
        />
      ) : null}

      {/* Two-step delete (never window.confirm) */}
      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent title="Delete decision?" className="max-w-sm">
          <DialogDescription>
            “{pendingDelete?.title}” will be removed from the decision log. This cannot be undone.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(null)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (target) void onMutate(() => api.deleteBrainstormDecision(boardId, target.id));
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

function DecisionEditDialog({
  decision,
  onClose,
  onSave,
}: {
  decision: BrainstormDecisionRecord;
  onClose: () => void;
  onSave: (patch: { title: string; rationale: string; status: BrainstormDecisionRecord["status"] }) => void;
}) {
  const [title, setTitle] = useState(decision.title);
  const [rationale, setRationale] = useState(decision.rationale);
  const [status, setStatus] = useState(decision.status);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent title="Edit decision" className="max-w-md">
        <div className="flex flex-col gap-2.5">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Decision title"
            className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 text-sm text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          />
          <textarea
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            aria-label="Decision rationale"
            rows={3}
            placeholder="Why was this decided?"
            className="rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-2 text-xs leading-relaxed text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          />
          <Select
            value={status}
            onValueChange={(v) => {
              const next = DECISION_STATUS_OPTIONS.find((o) => o.value === v)?.value;
              if (next) setStatus(next);
            }}
            items={toSelectItems(DECISION_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
          >
            <SelectTrigger aria-label="Decision status" className="h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DECISION_STATUS_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button
            variant="default"
            size="sm"
            disabled={!title.trim()}
            onClick={() => onSave({ title: title.trim(), rationale, status })}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Compile & Tasks tab — ASCII / Mermaid / Semantic IR + task DAG
// ---------------------------------------------------------------------------

function CompileTasksTab({
  board,
  tasks,
  compact,
  onMutate,
  onSendToComposer,
  onError,
}: {
  board: BrainstormBoardDetail["board"];
  tasks: BrainstormTaskRecord[];
  compact: boolean;
  onMutate: (action: () => Promise<unknown>) => Promise<boolean>;
  onSendToComposer?: (text: string) => void;
  onError: (e: unknown) => void;
}) {
  const [format, setFormat] = useState<BrainstormCompileFormat>("ascii");
  const [compiled, setCompiled] = useState<BrainstormCompiledView | null>(null);
  const [compiledUnavailable, setCompiledUnavailable] = useState(false);
  const [compiledLoading, setCompiledLoading] = useState(false);
  const [sentNote, setSentNote] = useState(false);
  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (sentTimer.current) clearTimeout(sentTimer.current); }, []);

  useEffect(() => {
    let cancelled = false;
    setCompiledLoading(true);
    setCompiledUnavailable(false);
    api
      .brainstormCompiled(board.id, format)
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setCompiled(res.data);
        } else {
          setCompiled(null);
          setCompiledUnavailable(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCompiled(null);
          setCompiledUnavailable(true);
        }
      })
      .finally(() => {
        if (!cancelled) setCompiledLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [board.id, board.version, format]);

  const sendToThread = () => {
    if (!compiled || !onSendToComposer) return;
    onSendToComposer(compileSendText(board.title, format, compiled.content));
    setSentNote(true);
    if (sentTimer.current) clearTimeout(sentTimer.current);
    sentTimer.current = setTimeout(() => setSentNote(false), 2000);
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto", compact ? "p-2" : "p-3")}>
      {/* Compile section */}
      <section className="flex min-h-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={format}
            onValueChange={(v) => {
              const next = BRAINSTORM_COMPILE_FORMATS.find((f) => f.id === v)?.id;
              if (next) setFormat(next);
            }}
            items={toSelectItems(BRAINSTORM_COMPILE_FORMATS.map((f) => ({ value: f.id, label: f.label })))}
          >
            <SelectTrigger aria-label="Compile format" className="h-7 w-36 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BRAINSTORM_COMPILE_FORMATS.map((f) => (
                <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {compiled ? (
            <Badge variant="muted" title="Honest approximate prompt-token estimate">~{compiled.approxTokens} tok</Badge>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5">
            {compiled ? <CopyButton text={compiled.content} label={`Copy ${format}`} showLabel /> : null}
            {compiled && onSendToComposer ? (
              <Button variant="default" size="sm" onClick={sendToThread}>
                {sentNote ? <Check className="h-3 w-3" /> : <Send className="h-3 w-3" />}
                <span>{sentNote ? "Sent" : "Send to Thread"}</span>
              </Button>
            ) : null}
          </span>
        </div>
        {compiledLoading ? (
          <p className="text-xs text-[var(--muted-foreground)]">Compiling…</p>
        ) : compiledUnavailable ? (
          <p className="text-xs text-[var(--muted-foreground)]">
            Compile preview unavailable on this server (needs the Brainstorm backend).
          </p>
        ) : compiled ? (
          <pre className="max-h-64 overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
            {compiled.content}
          </pre>
        ) : null}
      </section>

      {/* Tasks section */}
      <TasksSection boardId={board.id} tasks={tasks} compact={compact} onMutate={onMutate} onError={onError} />
    </div>
  );
}

function TasksSection({
  boardId,
  tasks,
  compact,
  onMutate,
  onError,
}: {
  boardId: string;
  tasks: BrainstormTaskRecord[];
  compact: boolean;
  onMutate: (action: () => Promise<unknown>) => Promise<boolean>;
  onError: (e: unknown) => void;
}) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("");
  const [adding, setAdding] = useState(false);
  const [calendarTask, setCalendarTask] = useState<BrainstormTaskRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BrainstormTaskRecord | null>(null);

  const add = async () => {
    const trimmed = title.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    const ok = await onMutate(() =>
      api.createBrainstormTask(boardId, { title: trimmed, ...(kind.trim() ? { taskKind: kind.trim() } : {}) }),
    );
    setAdding(false);
    if (ok) {
      setTitle("");
      setKind("");
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <ListChecks className="h-3.5 w-3.5 text-[var(--subtle-foreground)]" aria-hidden />
        <h3 className="text-xs font-semibold text-[var(--foreground)]">Tasks</h3>
      </div>

      <form
        className="flex flex-wrap items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add a task…"
          aria-label="Task title"
          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        />
        <input
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          placeholder="kind"
          aria-label="Task kind"
          className="h-7 w-20 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        />
        <Button type="submit" variant="default" size="sm" disabled={!title.trim() || adding}>
          <Plus className="h-3 w-3" />
          <span>Add</span>
        </Button>
      </form>

      {tasks.length === 0 ? (
        <p className="px-1 py-4 text-center text-xs text-[var(--muted-foreground)]">
          No tasks yet — agents can propose a draft DAG with honest ~P50–P90 ranges.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {tasks.map((t) => {
            const range = formatTokenRange(t.estTokensP50, t.estTokensP90);
            return (
              <li
                key={t.id}
                className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
              >
                <Badge variant={taskStatusTone(t.status)}>{t.status}</Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[var(--foreground)]">{t.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--muted-foreground)]">
                    {t.taskKind ? <span className="rounded border border-[var(--border-hairline)] px-1">{t.taskKind}</span> : null}
                    {range ? <span>{range}</span> : null}
                    {t.dependsOn.length > 0 ? <span>depends on {t.dependsOn.length}</span> : null}
                    {t.calendarEventId ? (
                      <span className="inline-flex items-center gap-1 text-[var(--success)]">
                        <CalendarCheck className="h-3 w-3" aria-hidden />
                        on calendar
                      </span>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Select
                    value={t.status}
                    onValueChange={(v) => {
                      const next = TASK_STATUS_OPTIONS.find((o) => o.value === v)?.value;
                      if (next) void onMutate(() => api.patchBrainstormTask(boardId, t.id, { status: next }));
                    }}
                    items={toSelectItems(TASK_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                  >
                    <SelectTrigger aria-label={`Status of ${t.title}`} className="h-6 w-24 px-1.5 text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TASK_STATUS_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {t.status !== "done" ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Send ${t.title} to calendar`} onClick={() => setCalendarTask(t)}>
                      <CalendarClock className="h-3 w-3" />
                    </Button>
                  ) : null}
                  {!compact ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Delete ${t.title}`} onClick={() => setPendingDelete(t)}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {calendarTask ? (
        <TaskCalendarDialog
          task={calendarTask}
          boardId={boardId}
          onClose={() => setCalendarTask(null)}
          onError={onError}
          onBooked={() => {
            setCalendarTask(null);
            void onMutate(async () => undefined);
          }}
        />
      ) : null}

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent title="Delete task?" className="max-w-sm">
          <DialogDescription>
            “{pendingDelete?.title}” will be removed from the board's task list. This cannot be undone.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(null)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (target) void onMutate(() => api.deleteBrainstormTask(boardId, target.id));
              }}
            >
              <Trash2 className="h-3 w-3" />
              <span>Delete</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function TaskCalendarDialog({
  task,
  boardId,
  onClose,
  onError,
  onBooked,
}: {
  task: BrainstormTaskRecord;
  boardId: string;
  onClose: () => void;
  onError: (e: unknown) => void;
  onBooked: () => void;
}) {
  const now = Date.now();
  const defaultStart = epochToDatetimeLocal(now + 60 * 60 * 1000);
  const defaultEnd = epochToDatetimeLocal(now + 2 * 60 * 60 * 1000);
  const [startAt, setStartAt] = useState(defaultStart);
  const [endAt, setEndAt] = useState(defaultEnd);
  const [timezone, setTimezone] = useState(() => {
    try {
      return detectTimeZone();
    } catch {
      return "UTC";
    }
  });
  const [booking, setBooking] = useState(false);

  const book = async () => {
    const startMs = datetimeLocalToEpochMs(startAt);
    const endMs = datetimeLocalToEpochMs(endAt);
    if (startMs === null || endMs === null || endMs <= startMs || booking) return;
    setBooking(true);
    try {
      await api.sendBrainstormTaskToCalendar(boardId, task.id, {
        startAt: startMs,
        endAt: endMs,
        timezone,
      });
      onBooked();
    } catch (e: unknown) {
      onError(e);
      setBooking(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent title="Send task to calendar" className="max-w-md">
        <DialogDescription>
          Books “{task.title}” as a real calendar event and links it back to the task.
        </DialogDescription>
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            <span>Starts</span>
            <input
              type="datetime-local"
              value={startAt}
              onChange={(e) => setStartAt(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            <span>Ends</span>
            <input
              type="datetime-local"
              value={endAt}
              onChange={(e) => setEndAt(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)] sm:col-span-2">
            <span>Time zone</span>
            <input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 font-mono text-xs text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            />
          </label>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="default" size="sm" disabled={booking || !startAt || !endAt} onClick={() => void book()}>
            <CalendarClock className="h-3 w-3" />
            <span>{booking ? "Booking…" : "Book event"}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
