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
import {
  computeBenchmarkRecommendations,
  findBenchmarkProfileMatch,
  type BenchmarkProfileHint,
  type BenchmarkRecommendation,
  type BenchmarkResponse,
  type BenchmarkSourceStatus,
  type BenchmarkUnavailableKind,
  type ProfileDiscovery,
  type ProfileRecord,
} from "@noodlecup/domain";
import { api } from "../../../api.js";
import type { ModuleContext } from "../../../modules/types.js";

export type BenchmarkTabId = "leaderboard" | "suggestions" | "live" | "local";

export const BENCHMARK_TABS: ReadonlyArray<{ id: BenchmarkTabId; label: string; shortLabel: string }> = [
  { id: "leaderboard", label: "Leaderboard", shortLabel: "Board" },
  { id: "suggestions", label: "Suggestions", shortLabel: "Suggest" },
  { id: "live", label: "Live: Artificial Analysis", shortLabel: "Live AA" },
  { id: "local", label: "Local Runs", shortLabel: "Local" },
];

export const AA_LEADERBOARD_URL = "https://artificialanalysis.ai/leaderboards/models";
export const AA_MODELS_URL = "https://artificialanalysis.ai/models";
export const AA_DOCS_URL = "https://artificialanalysis.ai/documentation";
export const AA_MCP_URL = "https://mcp.artificialanalysis.ai/mcp";

interface BenchmarksState {
  moduleCtx: ModuleContext;
  tab: BenchmarkTabId;
  setTab: (tab: BenchmarkTabId) => void;
  data: BenchmarkResponse | null;
  sources: BenchmarkSourceStatus[];
  aaKeyConfigured: boolean;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  nowMs: number;
  reload: (refresh?: boolean) => Promise<void>;
  keyDialogOpen: boolean;
  setKeyDialogOpen: (open: boolean) => void;
  recommendations: BenchmarkRecommendation[];
  unavailableKinds: BenchmarkUnavailableKind[];
  matchedProfilesByModelId: ReadonlyMap<string, BenchmarkProfileHint>;
  matchedModelIds: ReadonlySet<string>;
}

const BenchmarksContext = createContext<BenchmarksState | null>(null);

export function useBenchmarks(): BenchmarksState {
  const ctx = useContext(BenchmarksContext);
  if (!ctx) throw new Error("Benchmarks slots must render inside BenchmarksModuleProvider");
  return ctx;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function toProfileHints(
  profiles: readonly ProfileRecord[],
  discoveries?: Record<string, ProfileDiscovery>,
): BenchmarkProfileHint[] {
  return profiles.map((p) => {
    const discovered = discoveries?.[p.id]?.models.map((m) => m.id) ?? [];
    return {
      id: p.id,
      name: p.name,
      ...(p.defaultModel !== undefined ? { defaultModel: p.defaultModel } : {}),
      ...(discovered.length > 0 ? { modelIds: discovered } : {}),
    };
  });
}

/**
 * Shared state provider for the Benchmarks 4-column module slots
 * (docs/benchmark-module-blueprint.md §3.5). All metrics come strictly from
 * live server API responses — zero hardcoded fake scores or snapshots.
 */
export function BenchmarksModuleProvider({ children, ctx }: { children: ReactNode; ctx: ModuleContext }) {
  const [tab, setTab] = useState<BenchmarkTabId>("leaderboard");
  const [data, setData] = useState<BenchmarkResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Gentle ticker so relative freshness labels ("3m ago") stay accurate.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const reload = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await api.benchmarks({ refresh });
      if (!mountedRef.current) return;
      setData(res);
      setNowMs(Date.now());
    } catch (e) {
      if (!mountedRef.current) return;
      const msg = errText(e);
      setError(msg);
      onErrorRef.current?.(msg);
    } finally {
      if (!mountedRef.current) return;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void reload(false);
  }, [reload]);

  const sources = data?.sources ?? [];
  const aaStatus = sources.find((s) => s.source === "artificial_analysis") ?? null;
  const aaKeyConfigured = aaStatus?.keyConfigured ?? false;

  const profileHints = useMemo(
    () => toProfileHints(ctx.profiles, ctx.discoveries),
    [ctx.profiles, ctx.discoveries],
  );

  const models = data?.models ?? [];

  const { recommendations, unavailableKinds } = useMemo(
    () => computeBenchmarkRecommendations(models, profileHints),
    [models, profileHints],
  );

  const matchedProfilesByModelId = useMemo(() => {
    const map = new Map<string, BenchmarkProfileHint>();
    if (profileHints.length === 0) return map;
    for (const model of models) {
      const match = findBenchmarkProfileMatch(model, profileHints);
      if (match) map.set(model.id, match);
    }
    return map;
  }, [models, profileHints]);

  const matchedModelIds = useMemo(
    () => new Set(matchedProfilesByModelId.keys()),
    [matchedProfilesByModelId],
  );

  const value: BenchmarksState = {
    moduleCtx: ctx,
    tab,
    setTab,
    data,
    sources,
    aaKeyConfigured,
    loading,
    refreshing,
    error,
    nowMs,
    reload,
    keyDialogOpen,
    setKeyDialogOpen,
    recommendations,
    unavailableKinds,
    matchedProfilesByModelId,
    matchedModelIds,
  };

  return <BenchmarksContext.Provider value={value}>{children}</BenchmarksContext.Provider>;
}
