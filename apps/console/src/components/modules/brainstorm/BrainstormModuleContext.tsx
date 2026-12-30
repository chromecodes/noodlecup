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
import type { ProjectRecord } from "@noodlecup/domain";
import type { ModuleContext } from "../../../modules/types.js";
import type { ThemeMode } from "../../../lib/prefs.js";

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
  creating: boolean;
  projects: ProjectRecord[];
  /** Shell theme mode for the Excalidraw canvas polarity (defaults to dark). */
  theme: ThemeMode;
  openThread: (threadId: string) => void;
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
    creating,
    projects: ctx.projects,
    theme: ctx.theme ?? "dark",
    openThread: ctx.openThread,
    onError: ctx.onError,
  };

  return <BrainstormModuleContext.Provider value={state}>{children}</BrainstormModuleContext.Provider>;
}
