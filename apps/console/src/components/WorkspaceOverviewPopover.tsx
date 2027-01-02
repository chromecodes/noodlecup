import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Clock,
  Cpu,
  Network,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  X,
} from "lucide-react";
import { api } from "../api.js";
import { cn } from "../lib/cn.js";
import { describeSchedule } from "../lib/cronLabel.js";
import { formatCostUsd, formatTokens } from "../lib/format.js";
import { formatCpuPct, formatMemoryBytes, formatRssVsHost, formatUptime } from "../lib/perfFormat.js";
import { buildSubagentTree, type SubagentTreeNode } from "../lib/subagents.js";
import {
  EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT,
  computeCacheHitPct,
  formatRelativeTimeShort,
  summarizeWorkspaceOverview,
  totalProcessCpuPct,
  type OverviewTabId,
  type WorkspaceOverviewSnapshot,
} from "../lib/workspaceOverview.js";
import { ListeningPortsList } from "./ListeningPortsList.js";
import { StatusDot } from "./StatusDot.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";

const POLL_INTERVAL_MS = 5_000;
const KILL_CONFIRM_RESET_MS = 4_000;

interface SectionErrors {
  services?: string;
  processes?: string;
  schedules?: string;
  subagents?: string;
  threadStats?: string;
  relay?: string;
  ports?: string;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return "Request failed";
}

function ratioLabel(active: number | null, total: number | null): string {
  if (active === null || total === null) return "—";
  return `${active} / ${total}`;
}

function relayStatusDot(state: string | null | undefined): string {
  if (state === "error") return "error";
  if (state === "connecting") return "running";
  return "idle";
}

function flattenTree(nodes: readonly SubagentTreeNode[], depth = 0): Array<{ node: SubagentTreeNode; depth: number }> {
  const out: Array<{ node: SubagentTreeNode; depth: number }> = [];
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.children.length > 0) {
      out.push(...flattenTree(node.children, depth + 1));
    }
  }
  return out;
}

export function WorkspaceOverviewPopover({
  threadId,
  isRunning,
  threadError,
  loadedTurnCount,
  loadedMessageCount,
  onOpenThread,
  onOpenUrl,
}: {
  threadId: string | null;
  isRunning: boolean;
  threadError?: string | null;
  loadedTurnCount?: number | null;
  loadedMessageCount?: number | null;
  onOpenThread?: (threadId: string) => void;
  /** Opens a listening port's http URL (e.g. in the right-panel Browser tab). */
  onOpenUrl?: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<OverviewTabId>("overview");
  const [snapshot, setSnapshot] = useState<WorkspaceOverviewSnapshot>(EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT);
  const [errors, setErrors] = useState<SectionErrors>({});
  const [loading, setLoading] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmKillId, setConfirmKillId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const fetchSeqRef = useRef(0);

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearConfirmTimer, [clearConfirmTimer]);

  const fetchSnapshot = useCallback(async (showSpinner = false) => {
    const seq = ++fetchSeqRef.current;
    if (showSpinner) setLoading(true);

    const [servicesRes, processesRes, schedulesRes, subagentsRes, statsRes, relayRes, portsRes] =
      await Promise.allSettled([
        api.listServices(),
        api.listProcesses(),
        api.listSchedules(),
        threadId ? api.threadSubagents(threadId) : Promise.resolve(null),
        threadId ? api.threadStats(threadId) : Promise.resolve(null),
        api.relayStatus(),
        api.listPorts(),
      ]);

    if (seq !== fetchSeqRef.current) return;

    const nextErrors: SectionErrors = {};
    let nextServices: WorkspaceOverviewSnapshot["services"] = null;
    if (servicesRes.status === "fulfilled") {
      nextServices = servicesRes.value.ok ? servicesRes.value.data : null;
    } else {
      nextErrors.services = errorMessage(servicesRes.reason);
    }

    let nextProcesses: WorkspaceOverviewSnapshot["processes"] = null;
    if (processesRes.status === "fulfilled") {
      nextProcesses = processesRes.value.ok ? processesRes.value.data : null;
    } else {
      nextErrors.processes = errorMessage(processesRes.reason);
    }

    let nextSchedules: WorkspaceOverviewSnapshot["schedules"] = null;
    if (schedulesRes.status === "fulfilled") {
      nextSchedules = schedulesRes.value.ok ? schedulesRes.value.data : null;
    } else {
      nextErrors.schedules = errorMessage(schedulesRes.reason);
    }

    let nextSubagents: WorkspaceOverviewSnapshot["subagents"] = null;
    if (threadId) {
      if (subagentsRes.status === "fulfilled") {
        nextSubagents = subagentsRes.value ? subagentsRes.value.subagents : null;
      } else {
        nextErrors.subagents = errorMessage(subagentsRes.reason);
      }
    }

    let nextStats: WorkspaceOverviewSnapshot["threadStats"] = null;
    if (threadId) {
      if (statsRes.status === "fulfilled") {
        nextStats = statsRes.value;
      } else {
        nextErrors.threadStats = errorMessage(statsRes.reason);
      }
    }

    let nextRelay: WorkspaceOverviewSnapshot["relay"] = null;
    if (relayRes.status === "fulfilled") {
      nextRelay = relayRes.value;
    } else {
      nextErrors.relay = errorMessage(relayRes.reason);
    }

    let nextPorts: WorkspaceOverviewSnapshot["ports"] = null;
    if (portsRes.status === "fulfilled") {
      nextPorts = portsRes.value.ok ? portsRes.value.data.ports : null;
    } else {
      nextErrors.ports = errorMessage(portsRes.reason);
    }

    setSnapshot((prev) => ({
      services: servicesRes.status === "fulfilled" ? nextServices : prev.services,
      processes: processesRes.status === "fulfilled" ? nextProcesses : prev.processes,
      schedules: schedulesRes.status === "fulfilled" ? nextSchedules : prev.schedules,
      subagents: !threadId ? null : subagentsRes.status === "fulfilled" ? nextSubagents : prev.subagents,
      threadStats: !threadId ? null : statsRes.status === "fulfilled" ? nextStats : prev.threadStats,
      relay: relayRes.status === "fulfilled" ? nextRelay : prev.relay,
      ports: portsRes.status === "fulfilled" ? nextPorts : prev.ports,
    }));
    setErrors(nextErrors);
    setLastUpdatedAt(Date.now());
    setLoading(false);
  }, [threadId]);

  useEffect(() => {
    if (!open) {
      clearConfirmTimer();
      setConfirmKillId(null);
      return;
    }
    void fetchSnapshot(true);

    let timerId: number | null = null;
    const stopPolling = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };
    const startPolling = () => {
      stopPolling();
      if (document.visibilityState === "visible") {
        timerId = window.setInterval(() => {
          void fetchSnapshot(false);
        }, POLL_INTERVAL_MS);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void fetchSnapshot(false);
        startPolling();
      } else {
        stopPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [open, fetchSnapshot, clearConfirmTimer]);

  const summary = useMemo(() => summarizeWorkspaceOverview(snapshot), [snapshot]);
  const cacheHitPct = useMemo(() => computeCacheHitPct(snapshot.threadStats), [snapshot.threadStats]);
  const totalCpu = useMemo(() => totalProcessCpuPct(snapshot.processes), [snapshot.processes]);
  const subagentRows = useMemo(
    () => (snapshot.subagents ? flattenTree(buildSubagentTree(snapshot.subagents)) : []),
    [snapshot.subagents],
  );

  const threadStatus = isRunning ? "running" : threadError ? "error" : threadId ? "idle" : null;
  const threadStatusLabel =
    threadStatus === "running"
      ? "Running"
      : threadStatus === "error"
        ? "Error"
        : threadStatus === "idle"
          ? "Idle"
          : "—";

  const runAction = useCallback(
    async (key: string, fn: () => Promise<unknown>) => {
      setBusyKey(key);
      setActionError(null);
      try {
        await fn();
        await fetchSnapshot(false);
      } catch (err) {
        setActionError(errorMessage(err));
      } finally {
        setBusyKey(null);
      }
    },
    [fetchSnapshot],
  );

  const handleKillPort = useCallback(
    (port: number) => runAction(`port:${port}`, () => api.killPort(port)),
    [runAction],
  );

  const handleKillClick = useCallback(
    (processId: string) => {
      if (confirmKillId !== processId) {
        clearConfirmTimer();
        setConfirmKillId(processId);
        confirmTimerRef.current = window.setTimeout(() => {
          setConfirmKillId((cur) => (cur === processId ? null : cur));
          confirmTimerRef.current = null;
        }, KILL_CONFIRM_RESET_MS);
        return;
      }
      clearConfirmTimer();
      setConfirmKillId(null);
      void runAction(`kill:${processId}`, () => api.killProcess(processId));
    },
    [confirmKillId, clearConfirmTimer, runAction],
  );

  const tabs: ReadonlyArray<{ id: OverviewTabId; label: string; count: number | null }> = [
    { id: "overview", label: "Overview", count: null },
    { id: "services", label: "Services", count: summary.servicesTotal },
    { id: "tasks", label: "Tasks", count: summary.tasksTotal },
    { id: "subagents", label: "Subagents", count: summary.subagentsTotal },
  ];

  const now = Date.now();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Workspace overview"
        title="Workspace overview (services, tasks, subagents, thread stats)"
        className={cn(
          "pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium backdrop-blur-sm transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          open
            ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
            : "border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
        )}
      >
        <Activity className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>Overview</span>
        {summary.errorCount > 0 ? (
          <span className="ml-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--destructive-text)]">
            {summary.errorCount}
          </span>
        ) : summary.activeBadgeCount > 0 ? (
          <span className="ml-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--primary)]">
            {summary.activeBadgeCount}
          </span>
        ) : null}
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        className="w-[380px] max-w-[calc(100vw-2rem)] overflow-hidden p-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--foreground)]">Workspace Overview</div>
            <div className="text-[10.5px] text-[var(--subtle-foreground)]">
              {lastUpdatedAt ? `Updated ${formatRelativeTimeShort(lastUpdatedAt, now)}` : "Loading live status…"}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void fetchSnapshot(true)}
              disabled={loading}
              aria-label="Refresh workspace overview"
              title="Refresh"
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close workspace overview"
              title="Close"
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Segmented tabs */}
        <div
          role="tablist"
          aria-label="Overview sections"
          className="grid grid-cols-4 gap-1 border-b border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-1"
        >
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={cn(
                  "inline-flex cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  active
                    ? "border border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "border border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <span className="truncate">{t.label}</span>
                {t.count !== null && t.count > 0 ? (
                  <span className="font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                    {t.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {actionError ? (
          <div className="flex items-center gap-1.5 border-b border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1.5 text-[11px] text-[var(--destructive-text)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{actionError}</span>
          </div>
        ) : null}

        {/* Scrollable body */}
        <div className="max-h-[420px] overflow-y-auto bg-[var(--popover)] p-3">
          {tab === "overview" ? (
            <div className="space-y-2.5">
              {/* 2x2 summary grid */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTab("services")}
                  className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5 text-left transition outline-none hover:border-[var(--border)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                    <Server className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Services</span>
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--foreground)]">
                    {ratioLabel(summary.servicesRunning, summary.servicesTotal)}
                  </div>
                  <div
                    className={cn(
                      "mt-0.5 text-[10.5px]",
                      (summary.servicesErrored ?? 0) > 0
                        ? "text-[var(--destructive-text)]"
                        : "text-[var(--subtle-foreground)]",
                    )}
                  >
                    {errors.services
                      ? "Unavailable"
                      : (summary.servicesErrored ?? 0) > 0
                        ? `${summary.servicesErrored} errored`
                        : "running / total"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab("tasks")}
                  className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5 text-left transition outline-none hover:border-[var(--border)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                    <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Tasks</span>
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--foreground)]">
                    {ratioLabel(summary.tasksEnabled, summary.tasksTotal)}
                  </div>
                  <div
                    className={cn(
                      "mt-0.5 text-[10.5px]",
                      (summary.tasksErrored ?? 0) > 0
                        ? "text-[var(--destructive-text)]"
                        : "text-[var(--subtle-foreground)]",
                    )}
                  >
                    {errors.schedules
                      ? "Unavailable"
                      : (summary.tasksErrored ?? 0) > 0
                        ? `${summary.tasksErrored} last failed`
                        : "enabled / total"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab("subagents")}
                  className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5 text-left transition outline-none hover:border-[var(--border)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                    <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Subagents</span>
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--foreground)]">
                    {ratioLabel(summary.subagentsRunning, summary.subagentsTotal)}
                  </div>
                  <div
                    className={cn(
                      "mt-0.5 text-[10.5px]",
                      (summary.subagentsErrored ?? 0) > 0
                        ? "text-[var(--destructive-text)]"
                        : "text-[var(--subtle-foreground)]",
                    )}
                  >
                    {!threadId
                      ? "No active thread"
                      : errors.subagents
                        ? "Unavailable"
                        : (summary.subagentsErrored ?? 0) > 0
                          ? `${summary.subagentsErrored} errored`
                          : "running / total"}
                  </div>
                </button>

                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5">
                  <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--muted-foreground)]">
                    <span className="truncate">This Thread</span>
                    {threadStatus ? <StatusDot status={threadStatus} /> : null}
                  </div>
                  <div
                    className={cn(
                      "mt-1 text-sm font-semibold",
                      threadStatus === "error"
                        ? "text-[var(--destructive-text)]"
                        : "text-[var(--foreground)]",
                    )}
                  >
                    {threadStatusLabel}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] tabular-nums text-[var(--subtle-foreground)]">
                    {loadedTurnCount !== undefined && loadedTurnCount !== null
                      ? `${loadedTurnCount} turns`
                      : "—"}
                    {" · "}
                    {loadedMessageCount !== undefined && loadedMessageCount !== null
                      ? `${loadedMessageCount} msgs`
                      : "—"}
                  </div>
                </div>
              </div>

              {/* Active thread token metrics */}
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2">
                <div className="flex items-center justify-between text-[10.5px] text-[var(--muted-foreground)]">
                  <span>Thread usage</span>
                  <span className="font-mono tabular-nums text-[var(--foreground)]">
                    {snapshot.threadStats?.contextUsedPct !== null && snapshot.threadStats?.contextUsedPct !== undefined
                      ? `${Math.round(snapshot.threadStats.contextUsedPct)}% ctx`
                      : "—"}
                  </span>
                </div>
                {errors.threadStats ? (
                  <div className="mt-1 text-[11px] text-[var(--destructive-text)]">{errors.threadStats}</div>
                ) : (
                  <div className="mt-1.5 grid grid-cols-4 gap-1.5 text-[10.5px]">
                    <div>
                      <div className="text-[var(--subtle-foreground)]">In</div>
                      <div className="font-mono tabular-nums text-[var(--foreground)]">
                        {formatTokens(snapshot.threadStats?.inputTokens)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--subtle-foreground)]">Cache</div>
                      <div className="font-mono tabular-nums text-[var(--foreground)]">
                        {cacheHitPct !== null ? `${cacheHitPct}%` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--subtle-foreground)]">Out</div>
                      <div className="font-mono tabular-nums text-[var(--foreground)]">
                        {formatTokens(snapshot.threadStats?.outputTokens)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--subtle-foreground)]">Cost</div>
                      <div className="font-mono tabular-nums text-[var(--foreground)]">
                        {formatCostUsd(snapshot.threadStats?.costUsd)}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Processes / RAM / CPU row */}
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5 text-[var(--muted-foreground)]">
                  <Cpu className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Processes</span>
                </div>
                {errors.processes ? (
                  <span className="text-[var(--destructive-text)]">Unavailable</span>
                ) : (
                  <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-[var(--foreground)]">
                    <span>{summary.processesCount !== null ? `${summary.processesCount}` : "—"}</span>
                    <span className="text-[var(--subtle-foreground)]">
                      {snapshot.processes?.summary?.hostTotalMemBytes
                        ? formatRssVsHost(summary.processesRssBytes, snapshot.processes.summary.hostTotalMemBytes)
                        : formatMemoryBytes(summary.processesRssBytes)}
                    </span>
                    <span className="text-[var(--subtle-foreground)]">{formatCpuPct(totalCpu)}</span>
                  </div>
                )}
              </div>

              {/* Listening ports row (click → Services tab) */}
              <button
                type="button"
                onClick={() => setTab("services")}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-left text-[11px] transition outline-none hover:border-[var(--border)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                title="View listening ports in the Services tab"
              >
                <div className="flex min-w-0 items-center gap-1.5 text-[var(--muted-foreground)]">
                  <Network className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Ports</span>
                </div>
                {errors.ports ? (
                  <span className="text-[var(--destructive-text)]">Unavailable</span>
                ) : (
                  <span className="shrink-0 font-mono tabular-nums text-[var(--foreground)]">
                    {summary.portsCount !== null ? summary.portsCount : "—"}
                    <span className="ml-1 text-[10.5px] text-[var(--subtle-foreground)]">listening</span>
                  </span>
                )}
              </button>

              {/* Relay status row */}
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5 text-[var(--muted-foreground)]">
                  <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Relay</span>
                </div>
                {errors.relay ? (
                  <span className="text-[var(--destructive-text)]">Unavailable</span>
                ) : snapshot.relay ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <StatusDot status={relayStatusDot(snapshot.relay.state)} />
                    <span
                      className={cn(
                        "font-medium capitalize",
                        snapshot.relay.state === "error"
                          ? "text-[var(--destructive-text)]"
                          : snapshot.relay.state === "connected"
                            ? "text-[var(--success-text)]"
                            : "text-[var(--foreground)]",
                      )}
                    >
                      {snapshot.relay.state}
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-[var(--subtle-foreground)]">
                      · {snapshot.relay.pairedDeviceCount} dev
                    </span>
                  </div>
                ) : (
                  <span className="text-[var(--subtle-foreground)]">—</span>
                )}
              </div>
            </div>
          ) : null}

          {tab === "services" ? (
            <div className="space-y-3">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
                  <span>Managed Services</span>
                  <span className="font-mono tabular-nums">{ratioLabel(summary.servicesRunning, summary.servicesTotal)}</span>
                </div>
                {errors.services ? (
                  <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--destructive-text)]">
                    {errors.services}
                  </div>
                ) : !snapshot.services || snapshot.services.length === 0 ? (
                  <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
                    No managed services configured.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {snapshot.services.map((svc) => {
                      const isSvcRunning = svc.status === "running";
                      const busy = busyKey?.startsWith(`svc:${svc.id}:`) ?? false;
                      return (
                        <div
                          key={svc.id}
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <StatusDot status={svc.status === "errored" ? "error" : svc.status === "running" ? "running" : "idle"} />
                              <span className="truncate text-xs font-medium text-[var(--foreground)]">{svc.name}</span>
                              {svc.port !== null ? (
                                <span className="shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)]">:{svc.port}</span>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {isSvcRunning ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void runAction(`svc:${svc.id}:restart`, () => api.restartService(svc.id))}
                                    title="Restart service"
                                    aria-label={`Restart ${svc.name}`}
                                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--border-hairline)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
                                  >
                                    <RotateCw className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void runAction(`svc:${svc.id}:stop`, () => api.stopService(svc.id))}
                                    title="Stop service"
                                    aria-label={`Stop ${svc.name}`}
                                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--border-hairline)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--destructive-text)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
                                  >
                                    <Square className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void runAction(`svc:${svc.id}:start`, () => api.startService(svc.id))}
                                  title="Start service"
                                  aria-label={`Start ${svc.name}`}
                                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--border-hairline)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--success-text)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
                                >
                                  <Play className="h-3 w-3" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="mt-1 flex items-center gap-2 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                            <span
                              className={cn(
                                svc.status === "errored"
                                  ? "text-[var(--destructive-text)]"
                                  : svc.status === "running"
                                    ? "text-[var(--success-text)]"
                                    : undefined,
                              )}
                            >
                              {svc.status}
                            </span>
                            <span>pid {svc.pid ?? "—"}</span>
                            {svc.lastExitCode !== null ? <span>exit {svc.lastExitCode}</span> : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
                  <span>Processes</span>
                  <span className="font-mono tabular-nums">{summary.processesCount ?? "—"}</span>
                </div>
                {errors.processes ? (
                  <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--destructive-text)]">
                    {errors.processes}
                  </div>
                ) : !snapshot.processes || snapshot.processes.processes.length === 0 ? (
                  <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
                    No active processes reported.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {snapshot.processes.processes.map((proc) => {
                      const confirming = confirmKillId === proc.id;
                      const busy = busyKey === `kill:${proc.id}`;
                      return (
                        <div
                          key={proc.id}
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-[var(--foreground)]">{proc.label}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                                <span>pid {proc.pid ?? "—"}</span>
                                <span>{formatMemoryBytes(proc.rssBytes)}</span>
                                <span>{formatCpuPct(proc.cpuPct)}</span>
                                <span>{formatUptime(proc.startedAt, now)}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleKillClick(proc.id)}
                              aria-label={confirming ? `Confirm kill ${proc.label}` : `Kill ${proc.label}`}
                              className={cn(
                                "shrink-0 cursor-pointer rounded border px-2 py-0.5 text-[10.5px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                                confirming
                                  ? "border-[var(--destructive)] bg-[var(--surface-selected)] text-[var(--destructive-text)]"
                                  : "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--destructive-text)]",
                              )}
                            >
                              {confirming ? "Confirm?" : "Kill"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
                  <span>Listening Ports</span>
                  <span className="font-mono tabular-nums">{summary.portsCount ?? "—"}</span>
                </div>
                <ListeningPortsList
                  compact
                  ports={snapshot.ports}
                  loading={loading}
                  error={errors.ports ?? null}
                  onKillPort={handleKillPort}
                  {...(onOpenUrl ? { onOpenUrl } : {})}
                />
              </div>
            </div>
          ) : null}

          {tab === "tasks" ? (
            <div className="space-y-1.5">
              {errors.schedules ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--destructive-text)]">
                  {errors.schedules}
                </div>
              ) : !snapshot.schedules || snapshot.schedules.length === 0 ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
                  No scheduled tasks configured.
                </div>
              ) : (
                snapshot.schedules.map((task) => {
                  const busy = busyKey === `task:${task.id}`;
                  return (
                    <div
                      key={task.id}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <StatusDot status={task.lastStatus === "error" ? "error" : "idle"} />
                            <span className="truncate text-xs font-medium text-[var(--foreground)]">{task.name}</span>
                            {!task.enabled ? (
                              <span className="shrink-0 rounded bg-[var(--surface-recessed)] px-1 py-0 text-[9.5px] text-[var(--subtle-foreground)]">
                                paused
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-[var(--muted-foreground)]">
                            {describeSchedule(task.cronExpression, task.runAt)}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                            <span>next {formatRelativeTimeShort(task.nextRunAt, now)}</span>
                            <span>last {formatRelativeTimeShort(task.lastRunAt, now)}</span>
                          </div>
                          {task.lastError ? (
                            <div className="mt-1 truncate text-[10.5px] text-[var(--destructive-text)]" title={task.lastError}>
                              {task.lastError}
                            </div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runAction(`task:${task.id}`, () => api.runScheduleNow(task.id))}
                          aria-label={`Run ${task.name} now`}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[var(--border-hairline)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
                        >
                          <Play className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Run</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {tab === "subagents" ? (
            <div className="space-y-1.5">
              {!threadId ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
                  Open a thread to view its subagents.
                </div>
              ) : errors.subagents ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--destructive-text)]">
                  {errors.subagents}
                </div>
              ) : subagentRows.length === 0 ? (
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-3 text-center text-[11px] text-[var(--subtle-foreground)]">
                  No subagents for this thread.
                </div>
              ) : (
                subagentRows.map(({ node, depth }) => {
                  const sub = node.item;
                  const canOpen = Boolean(onOpenThread);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      disabled={!canOpen}
                      onClick={() => {
                        if (!onOpenThread) return;
                        onOpenThread(sub.id);
                        setOpen(false);
                      }}
                      style={{ paddingLeft: `${10 + Math.min(depth, 4) * 12}px` }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] py-2 pr-2.5 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        canOpen
                          ? "cursor-pointer hover:border-[var(--border)] hover:bg-[var(--state-hover)]"
                          : "cursor-default",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <StatusDot status={sub.status} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-[var(--foreground)]">{sub.title}</div>
                          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                            <span>{sub.status}</span>
                            {sub.model ? <span className="truncate">{sub.model}</span> : null}
                            <span>{formatRelativeTimeShort(sub.updatedAt, now)}</span>
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                        {sub.eventCount} ev
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
