import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, type BrainstormBoardRecord, type BrainstormBoardSummary, type BrainstormCreateInput } from "../../../api.js";
import type {
  GitStatus,
  ProfileDiscovery,
  ProfileRecord,
  ProjectRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import type { OpenFileInPanelHandler } from "../../FileReferenceLink.js";
import type { ModuleContext } from "../../../modules/types.js";
import type { ThemeMode } from "../../../lib/prefs.js";

export type BrainstormPanelTab = "thread" | "details";

/** Everything the Brainstorm module slots need — shared via `wrapSlots`. */
export interface BrainstormModuleState {
  boards: BrainstormBoardSummary[];
  loading: boolean;
  /** True when the server has no `/api/brainstorms` routes yet (calm degradation). */
  unavailable: boolean;
  search: string;
  setSearch: (q: string) => void;
  selectedId: string | null;
  selectBoard: (id: string | null) => void;
  selected: BrainstormBoardSummary | null;
  refresh: () => Promise<void>;
  createBoard: (input: BrainstormCreateInput) => Promise<BrainstormBoardRecord | null>;
  deleteBoard: (id: string) => Promise<boolean>;
  /** Create a new thread linked to a board and open it in the right-panel Thread tab. */
  createLinkedThread: (board: BrainstormBoardSummary) => Promise<ThreadRecord | null>;
  creatingThread: boolean;
  creating: boolean;
  /** Right-panel inspector tab (`thread` shows the worked sketch's thread inline). */
  activePanelTab: BrainstormPanelTab;
  setActivePanelTab: (tab: BrainstormPanelTab) => void;
  /** Explicit thread id shown inside the right-panel Thread tab (defaults to `selected.threadId`). */
  panelThreadId: string | null;
  /** Open a thread inside the Brainstorm right panel without leaving the canvas. */
  openPanelThread: (threadId: string) => void;
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  threads: ThreadRecord[];
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  gitStatuses: Record<string, GitStatus>;
  /** Shell theme mode for the Excalidraw canvas polarity (defaults to dark). */
  theme: ThemeMode;
  openThread: (threadId: string) => void;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onError?: (message: string) => void;
}

const BrainstormModuleContext = createContext<BrainstormModuleState | null>(null);

export function useBrainstormModule(): BrainstormModuleState {
  const state = useContext(BrainstormModuleContext);
  if (!state) throw new Error("useBrainstormModule must be used inside BrainstormModuleProvider");
  return state;
}

/**
 * Boards list + selection shared by the nav column, workspace, and inspector.
 * Selection follows the shell's `brainstormFocusBoardId` (thread-panel
 * "Open Full Board" jumps) while keeping manual nav selection authoritative
 * in between.
 */
export function BrainstormModuleProvider({ children, ctx }: { children: ReactNode; ctx: ModuleContext }) {
  const [boards, setBoards] = useState<BrainstormBoardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(ctx.brainstormFocusBoardId ?? null);
  const [creating, setCreating] = useState(false);
  const [creatingThread, setCreatingThread] = useState(false);
  const [activePanelTab, setActivePanelTab] = useState<BrainstormPanelTab>("details");
  const [panelThreadId, setPanelThreadId] = useState<string | null>(null);

  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

  const refresh = useCallback(async () => {
    try {
      const res = await api.listBrainstorms();
      if (res.ok) {
        setBoards(res.data.boards);
        setUnavailable(false);
      } else {
        setUnavailable(true);
      }
    } catch (e: unknown) {
      setUnavailable(true);
      onErrorRef.current?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Live refresh: initial mount + every WS `brainstorm_updated` broadcast.
  useEffect(() => {
    void refresh();
  }, [refresh, ctx.brainstormTick]);

  // Follow shell focus requests ("Open Full Board" from the thread panel).
  useEffect(() => {
    if (ctx.brainstormFocusBoardId) setSelectedId(ctx.brainstormFocusBoardId);
  }, [ctx.brainstormFocusBoardId]);

  const selectBoard = useCallback((id: string | null) => setSelectedId(id), []);

  const createBoard = useCallback(async (input: BrainstormCreateInput): Promise<BrainstormBoardRecord | null> => {
    setCreating(true);
    try {
      const res = await api.createBrainstorm(input);
      await refresh();
      setSelectedId(res.board.id);
      return res.board;
    } catch (e: unknown) {
      onErrorRef.current?.(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setCreating(false);
    }
  }, [refresh]);

  const deleteBoard = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await api.deleteBrainstorm(id);
        setBoards((cur) => cur.filter((b) => b.id !== id));
        setSelectedId((cur) => (cur === id ? null : cur));
        return true;
      } catch (e: unknown) {
        onErrorRef.current?.(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [],
  );

  const selected = useMemo(
    () => boards.find((b) => b.id === selectedId) ?? null,
    [boards, selectedId],
  );

  // Sync the right-panel default tab and thread whenever the selected board changes.
  useEffect(() => {
    const linked = selected?.threadId ?? null;
    setPanelThreadId(linked);
    setActivePanelTab(linked ? "thread" : "details");
  }, [selected?.id, selected?.threadId]);

  const openPanelThread = useCallback((threadId: string) => {
    setPanelThreadId(threadId);
    setActivePanelTab("thread");
  }, []);

  const createLinkedThread = useCallback(
    async (board: BrainstormBoardSummary): Promise<ThreadRecord | null> => {
      const readyProfile = ctx.profiles.find((p) => p.status === "ready") ?? ctx.profiles[0] ?? null;
      if (!readyProfile) {
        onErrorRef.current?.("Add a provider profile in Settings before starting a thread.");
        return null;
      }
      setCreatingThread(true);
      try {
        const thread = await api.createThread({
          profileId: readyProfile.id,
          projectId: board.projectId ?? null,
          title: board.title,
        });
        await api.patchBrainstorm(board.id, { threadId: thread.id });
        setBoards((cur) =>
          cur.map((b) => (b.id === board.id ? { ...b, threadId: thread.id } : b)),
        );
        setPanelThreadId(thread.id);
        setActivePanelTab("thread");
        void ctx.refreshAll?.();
        return thread;
      } catch (e: unknown) {
        onErrorRef.current?.(e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        setCreatingThread(false);
      }
    },
    [ctx.profiles, ctx.refreshAll],
  );

  const emptyDiscoveries = useMemo<Record<string, ProfileDiscovery>>(() => ({}), []);
  const emptyDiscoverLoading = useMemo<ReadonlySet<string>>(() => new Set<string>(), []);

  const state: BrainstormModuleState = {
    boards,
    loading,
    unavailable,
    search,
    setSearch,
    selectedId,
    selectBoard,
    selected,
    refresh,
    createBoard,
    deleteBoard,
    createLinkedThread,
    creatingThread,
    creating,
    activePanelTab,
    setActivePanelTab,
    panelThreadId,
    openPanelThread,
    projects: ctx.projects,
    profiles: ctx.profiles,
    threads: ctx.threads,
    discoveries: ctx.discoveries ?? emptyDiscoveries,
    discoverLoading: ctx.discoverLoading ?? emptyDiscoverLoading,
    gitStatuses: ctx.gitStatuses,
    theme: ctx.theme ?? "dark",
    openThread: ctx.openThread,
    ...(ctx.onOpenFileInPanel ? { onOpenFileInPanel: ctx.onOpenFileInPanel } : {}),
    onError: ctx.onError,
  };

  return <BrainstormModuleContext.Provider value={state}>{children}</BrainstormModuleContext.Provider>;
}
