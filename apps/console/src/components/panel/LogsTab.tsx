import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Container, Eraser, Loader2, RefreshCw, Waves } from "lucide-react";
import { api } from "../../api.js";
import type {
  DockerComposeStatusResult,
  InfraContainerStatus,
  K8sPodSummary,
  K8sStatusResult,
} from "../../lib/phaseT9Types.js";
import type { ServiceInstanceRecord, ServiceLogsResult } from "../../lib/connectionsTypes.js";
import { cn } from "../../lib/cn.js";
import { copyToClipboard } from "../../lib/clipboard.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import { ProcessPill } from "../ProcessPill.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

type LogSource = "services" | "docker" | "k8s";

const SOURCE_OPTIONS = [
  { value: "services", label: "Managed local services" },
  { value: "docker", label: "Docker / Compose" },
  { value: "k8s", label: "Kubernetes" },
] as const satisfies ReadonlyArray<{ value: LogSource; label: string }>;

/**
 * Phase T9 D2 — Live Streaming Logs & Infra tab.
 *
 * Source switch over managed services (ring-buffer tail), Docker/Compose
 * container status, and Kubernetes pods/logs. Regex filter, auto-refresh,
 * copy & clear. Honest `available: false` banners when `docker`/`kubectl`
 * are absent — never fabricated log lines.
 */
export function LogsTab({ onError }: { onError?: (message: string) => void }) {
  const [source, setSource] = useState<LogSource>("services");
  const [filter, setFilter] = useState("");
  const [filterError, setFilterError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [cleared, setCleared] = useState(false);

  // ---- services ----
  const [services, setServices] = useState<ServiceInstanceRecord[] | null>(null);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [serviceLogs, setServiceLogs] = useState<ServiceLogsResult | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);

  // ---- docker ----
  const [docker, setDocker] = useState<DockerComposeStatusResult | null>(null);
  const [dockerLoading, setDockerLoading] = useState(false);

  // ---- k8s ----
  const [k8s, setK8s] = useState<K8sStatusResult | null>(null);
  const [k8sLoading, setK8sLoading] = useState(false);
  const [podKey, setPodKey] = useState<string | null>(null);
  const [k8sLogs, setK8sLogs] = useState<string[] | null>(null);
  const [k8sLogsError, setK8sLogsError] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadServices = useCallback(async () => {
    try {
      const res = await api.listServices();
      setServices(res.ok ? res.data : null);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
      setServices(null);
    }
  }, [onError]);

  const loadServiceLogs = useCallback(
    async (id: string) => {
      setLogsLoading(true);
      try {
        const res = await api.getServiceLogs(id, 200);
        setServiceLogs(res.ok ? res.data : null);
      } catch (e) {
        setServiceLogs({ lines: [], error: e instanceof Error ? e.message : String(e) });
      } finally {
        setLogsLoading(false);
      }
    },
    [],
  );

  const loadDocker = useCallback(async () => {
    setDockerLoading(true);
    try {
      const res = await api.listDockerCompose();
      setDocker(res.ok ? res.data : null);
    } catch {
      setDocker(null);
    } finally {
      setDockerLoading(false);
    }
  }, []);

  const loadK8s = useCallback(async () => {
    setK8sLoading(true);
    try {
      const res = await api.listK8s();
      setK8s(res.ok ? res.data : null);
    } catch {
      setK8s(null);
    } finally {
      setK8sLoading(false);
    }
  }, []);

  const loadK8sLogs = useCallback(
    async (pod: K8sPodSummary) => {
      setK8sLogsError(null);
      setK8sLogs(null);
      try {
        const res = await api.getK8sLogs(pod.name, pod.namespace, 200);
        if (!res.ok) {
          setK8sLogsError("Not available on this server yet.");
        } else if (!res.data.available) {
          setK8sLogsError(res.data.error ?? "kubectl or the cluster is not available.");
        } else {
          setK8sLogs(res.data.lines);
        }
      } catch (e) {
        setK8sLogsError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  // Initial loads per source.
  useEffect(() => {
    setCleared(false);
    if (source === "services") {
      void loadServices();
      setServiceLogs(null);
    } else if (source === "docker") {
      void loadDocker();
    } else {
      void loadK8s();
      setK8sLogs(null);
      setPodKey(null);
    }
  }, [source, loadServices, loadDocker, loadK8s]);

  // Keep the selected service valid when the list changes.
  useEffect(() => {
    if (source !== "services" || !services) return;
    if (serviceId === null || !services.some((s) => s.id === serviceId)) {
      const running = services.find((s) => s.status === "running") ?? services[0] ?? null;
      setServiceId(running?.id ?? null);
    }
  }, [services, serviceId, source]);

  useEffect(() => {
    if (source === "services" && serviceId) void loadServiceLogs(serviceId);
  }, [source, serviceId, loadServiceLogs]);

  // Auto-refresh (5s) while enabled.
  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (!autoRefresh) return undefined;
    timerRef.current = setInterval(() => {
      if (source === "services" && serviceId) void loadServiceLogs(serviceId);
      else if (source === "docker") void loadDocker();
      else if (source === "k8s") {
        void loadK8s();
        const pod = k8s?.pods.find((p) => podKey !== null && `${p.namespace ?? ""}/${p.name}` === podKey);
        if (pod) void loadK8sLogs(pod);
      }
    }, 5000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [autoRefresh, source, serviceId, k8s, podKey, loadServiceLogs, loadDocker, loadK8s, loadK8sLogs]);

  // Regex filter validation (honest error, never a crash).
  const filterRegex = useMemo(() => {
    if (!filter.trim()) return null;
    try {
      return new RegExp(filter, "i");
    } catch {
      return undefined; // invalid
    }
  }, [filter]);

  useEffect(() => {
    setFilterError(filterRegex === undefined ? "Invalid regular expression." : null);
  }, [filterRegex]);

  const rawLines: string[] =
    source === "services"
      ? serviceLogs?.lines ?? []
      : source === "k8s"
        ? k8sLogs ?? []
        : [];

  const lines = useMemo(() => {
    if (cleared) return [];
    if (!filterRegex) return rawLines;
    if (filterRegex === undefined) return rawLines; // invalid regex → show unfiltered
    return rawLines.filter((line) => filterRegex.test(line));
  }, [rawLines, filterRegex, cleared]);

  const selectedPod = podKey !== null && k8s ? k8s.pods.find((p) => `${p.namespace ?? ""}/${p.name}` === podKey) ?? null : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header: source + filter + controls + D7 process pill */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Select
          value={source}
          onValueChange={(v) => setSource(v === "docker" || v === "k8s" ? v : "services")}
          items={toSelectItems(SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
        >
          <SelectTrigger aria-label="Log source" className="h-6 w-44 px-2 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SOURCE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        {source === "services" && services !== null && services.length > 0 ? (
          <Select
            value={serviceId ?? ""}
            onValueChange={(v) => { setServiceId(v || null); setCleared(false); }}
            items={toSelectItems(services.map((s) => ({ value: s.id, label: `${s.name} (${s.status})` })))}
          >
            <SelectTrigger aria-label="Service" className="h-6 w-36 px-2 text-[11px]">
              <SelectValue placeholder="service…" />
            </SelectTrigger>
            <SelectContent>
              {services.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.name} ({s.status})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="regex filter…"
          aria-label="Regex filter"
          className={cn("h-6 min-w-0 flex-1 px-2 font-mono text-[11px]", filterError && "border-[var(--surface-destructive-border)]")}
        />

        <button
          type="button"
          role="switch"
          aria-checked={autoRefresh}
          aria-label="Auto-refresh every 5 seconds"
          title="Auto-refresh every 5s"
          onClick={() => setAutoRefresh((v) => !v)}
          className={cn(
            "relative inline-flex h-4.5 w-8 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
            autoRefresh ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
          )}
        >
          <span
            className={cn(
              "inline-block h-3 w-3 rounded-full bg-[var(--foreground)] transition-transform",
              autoRefresh ? "translate-x-[16px]" : "translate-x-[2px]",
            )}
          />
        </button>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Copy visible logs"
          title="Copy visible logs"
          disabled={lines.length === 0}
          onClick={() => void copyToClipboard(lines.join("\n"))}
        >
          <Waves className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Clear visible logs"
          title="Clear the visible buffer (server log stays intact)"
          disabled={lines.length === 0}
          onClick={() => setCleared(true)}
        >
          <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <ProcessPill />
      </div>

      {filterError ? (
        <div className="shrink-0 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1 text-[11px] text-[var(--destructive-text)]">
          {filterError}
        </div>
      ) : null}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {source === "services" ? (
          services === null ? (
            <EmptyState text="Not available on this server yet — the managed service runtime ships with a newer Noodlecup server." />
          ) : services.length === 0 ? (
            <EmptyState text="No managed services yet. Add one in Settings → Databases & Services." />
          ) : !serviceId ? (
            <EmptyState text="Select a service to tail its log ring buffer." />
          ) : logsLoading && serviceLogs === null ? (
            <LoadingState />
          ) : serviceLogs?.error ? (
            <EmptyState text={serviceLogs.error} />
          ) : cleared ? (
            <EmptyState text="Buffer cleared visually — refresh or wait for auto-refresh to re-tail." />
          ) : lines.length === 0 ? (
            <EmptyState text="No output captured yet." />
          ) : (
            <LogLines lines={lines} />
          )
        ) : source === "docker" ? (
          dockerLoading ? (
            <LoadingState />
          ) : docker === null || !docker.available ? (
            <div className="p-3">
              <Alert variant="warning" className="text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {docker?.error ?? "Docker is not available on this server."} Container status and log
                  streaming need a working <span className="font-mono">docker</span> CLI.
                </span>
              </Alert>
            </div>
          ) : docker.containers.length === 0 ? (
            <EmptyState text="No Docker containers found (docker compose ps returned none)." />
          ) : (
            <div className="space-y-1.5 p-2">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
                <Container className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{docker.containers.length} container(s) — read-mostly status view</span>
                <Button variant="ghost" size="xs" className="ml-auto" onClick={() => void loadDocker()}>
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Refresh</span>
                </Button>
              </div>
              {docker.containers.map((container) => (
                <ContainerRow key={container.id} container={container} />
              ))}
              <p className="px-1 text-[10.5px] text-[var(--subtle-foreground)]">
                Per-container log streaming ships with a newer Noodlecup server — nothing is fabricated here.
              </p>
            </div>
          )
        ) : k8sLoading ? (
          <LoadingState />
        ) : k8s === null || !k8s.available ? (
          <div className="p-3">
            <Alert variant="warning" className="text-xs">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {k8s?.error ?? "Kubernetes is not available on this server."} Pod listing and logs need{" "}
                <span className="font-mono">kubectl</span> and a reachable cluster.
              </span>
            </Alert>
          </div>
        ) : k8s.pods.length === 0 ? (
          <EmptyState text="No pods found in the current context." />
        ) : (
          <div className="flex h-full min-h-0">
            {/* Pod list */}
            <div className="w-52 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] py-1">
              {k8s.pods.map((pod) => {
                const key = `${pod.namespace ?? ""}/${pod.name}`;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => { setPodKey(key); setCleared(false); void loadK8sLogs(pod); }}
                    className={cn(
                      "block w-full cursor-pointer px-2 py-1 text-left transition",
                      podKey === key
                        ? "bg-[var(--state-active)]"
                        : "hover:bg-[var(--state-hover)]",
                    )}
                    title={`${pod.name}${pod.namespace ? ` (${pod.namespace})` : ""}`}
                  >
                    <span className="block truncate font-mono text-[11px] text-[var(--foreground)]">{pod.name}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--subtle-foreground)]">
                      {pod.namespace ? <span className="truncate">{pod.namespace}</span> : null}
                      {pod.status ? <Badge variant={pod.status === "Running" ? "success" : "muted"}>{pod.status}</Badge> : null}
                      {pod.ready ? <span>{pod.ready}</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
            {/* Pod logs */}
            <div className="min-w-0 flex-1 overflow-y-auto">
              {!selectedPod ? (
                <EmptyState text="Select a pod to tail its logs." />
              ) : k8sLogsError ? (
                <div className="p-3 text-xs text-[var(--destructive-text)]">{k8sLogsError}</div>
              ) : k8sLogs === null ? (
                <LoadingState />
              ) : cleared ? (
                <EmptyState text="Buffer cleared visually — select the pod again to re-tail." />
              ) : lines.length === 0 ? (
                <EmptyState text="No log lines returned." />
              ) : (
                <LogLines lines={lines} />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LogLines({ lines }: { lines: string[] }) {
  return (
    <pre className="whitespace-pre-wrap break-all px-2 py-1.5 font-mono text-[11px] leading-[1.5] text-[var(--readback-foreground)]">
      {lines.join("\n")}
    </pre>
  );
}

function ContainerRow({ container }: { container: InfraContainerStatus }) {
  const running = container.state === "running";
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-[11px]">
      <span
        aria-hidden="true"
        className={cn("inline-block h-2 w-2 shrink-0 rounded-full", running ? "bg-[var(--success)]" : "bg-[var(--subtle-foreground)]")}
      />
      <span className="min-w-0 flex-1 truncate font-mono text-[var(--foreground)]" title={container.name}>
        {container.name}
      </span>
      {container.service ? <Badge variant="outline">{container.service}</Badge> : null}
      {container.image ? (
        <span className="max-w-[160px] truncate font-mono text-[10px] text-[var(--subtle-foreground)]" title={container.image}>
          {container.image}
        </span>
      ) : null}
      <span className={cn("text-[10px]", running ? "text-[var(--success)]" : "text-[var(--muted-foreground)]")}>
        {container.state ?? container.status ?? "unknown"}
      </span>
      {container.ports.length > 0 ? (
        <span className="font-mono text-[10px] text-[var(--subtle-foreground)]">{container.ports.join(", ")}</span>
      ) : null}
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
      {text}
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      <span>Loading…</span>
    </div>
  );
}