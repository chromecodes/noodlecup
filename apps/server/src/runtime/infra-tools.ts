import { dirname } from "node:path";
import {
  runSpawnCapture,
  spawnMissingCli,
  type SpawnCaptureResult,
} from "./spawn-capture.js";

export type InfraSpawnFn = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; maxOutputChars?: number },
) => Promise<SpawnCaptureResult>;

export class InfraToolError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InfraToolError";
  }
}

const MAX_INFRA_OUTPUT_CHARS = 16_000;
const MAX_K8S_EVENTS = 200;
const MAX_K8S_PODS = 500;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function cleanArg(value: unknown, label: string, maxLen = 512): string | null {
  if (value === undefined || value === null) return null;
  const str = String(value).trim();
  if (!str) return null;
  if (
    str.length > maxLen ||
    str.startsWith("-") ||
    /[\u0000-\u001f\u007f]/.test(str)
  ) {
    throw new InfraToolError(400, "invalid_argument", `invalid ${label}`);
  }
  return str;
}

/** Docker Compose service name / project name allowlist (never starts with `-`). */
export function isValidComposeName(raw: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(raw);
}

/** Kubernetes DNS-1123 label/subdomain allowlist (never starts with `-`). */
export function isValidK8sName(raw: string): boolean {
  return /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(raw);
}

const K8S_KINDS = ["deployment", "statefulset", "daemonset"] as const;
export type K8sWorkloadKind = (typeof K8S_KINDS)[number];

export interface DockerComposeService {
  id: string;
  name: string;
  service: string;
  image: string;
  command: string;
  state: string;
  status: string;
  health: string | null;
  exitCode: number | null;
  ports: string;
  running: boolean;
}

function parseComposeExitCode(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) return Number(raw.trim());
  return null;
}

function toComposeService(obj: Record<string, unknown>): DockerComposeService | null {
  const name =
    typeof obj.Name === "string"
      ? obj.Name
      : typeof obj.Service === "string"
        ? obj.Service
        : "";
  const service = typeof obj.Service === "string" ? obj.Service : name;
  if (!name && !service) return null;
  const state = typeof obj.State === "string" ? obj.State : "";
  const status = typeof obj.Status === "string" ? obj.Status : "";
  const health =
    typeof obj.Health === "string"
      ? obj.Health
      : typeof obj.HealthCheck === "string"
        ? obj.HealthCheck
        : null;
  return {
    id: typeof obj.ID === "string" ? obj.ID : typeof obj.Id === "string" ? obj.Id : "",
    name: name || service,
    service: service || name,
    image: typeof obj.Image === "string" ? obj.Image : "",
    command: typeof obj.Command === "string" ? obj.Command : "",
    state,
    status,
    health: health && health.length > 0 ? health : null,
    exitCode: parseComposeExitCode(obj.ExitCode),
    ports: typeof obj.Ports === "string" ? obj.Ports : "",
    running: state.toLowerCase() === "running" || /^up\b/i.test(status),
  };
}

/**
 * Parse `docker compose ps --format json`. Supports both a JSON array and
 * newline-delimited JSON objects (docker compose v2 variants).
 */
export function parseDockerComposePs(stdout: string): DockerComposeService[] {
  const text = String(stdout ?? "").trim();
  if (!text) return [];
  const out: DockerComposeService[] = [];
  let items: unknown[] | null = null;
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      /* fall through to line parsing */
    }
  }
  if (items) {
    for (const raw of items) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const svc = toComposeService(raw as Record<string, unknown>);
      if (svc) out.push(svc);
      if (out.length >= MAX_K8S_PODS) break;
    }
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const svc = toComposeService(parsed as Record<string, unknown>);
      if (svc) out.push(svc);
      if (out.length >= MAX_K8S_PODS) break;
    } catch {
      /* ignore non-JSON noise */
    }
  }
  return out;
}

export interface DockerComposeStatusResult {
  available: boolean;
  installed: boolean;
  ok: boolean;
  cwd: string | null;
  file: string | null;
  services: DockerComposeService[];
  count: number;
  running: number;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  error: string | null;
}

export interface DockerComposeActionInput {
  action: string;
  confirm?: boolean;
  cwd?: string;
  file?: string;
  projectName?: string;
  services?: string[];
  timeoutMs?: number;
}

export interface DockerComposeActionResult {
  ok: boolean;
  available: boolean;
  installed: boolean;
  action: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  error: string | null;
}

function composeBaseArgs(opts: { file?: string; projectName?: string }): string[] {
  const args = ["compose"];
  if (opts.file) args.push("-f", opts.file);
  if (opts.projectName) args.push("-p", opts.projectName);
  return args;
}

function boundedTail(text: string, max = MAX_INFRA_OUTPUT_CHARS): string {
  return text.length > max ? text.slice(-max) : text;
}

export interface K8sPodInfo {
  name: string;
  namespace: string;
  phase: string;
  ready: string;
  readyContainers: number;
  totalContainers: number;
  restarts: number;
  nodeName: string | null;
  podIP: string | null;
  startTime: string | null;
}

export interface K8sPodsResult {
  available: boolean;
  installed: boolean;
  ok: boolean;
  namespace: string | null;
  allNamespaces: boolean;
  pods: K8sPodInfo[];
  count: number;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  error: string | null;
}

/** Parse `kubectl get pods -o json` into flat pod rows (bounded). */
export function parseKubectlPods(stdout: string): K8sPodInfo[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(stdout ?? ""));
  } catch {
    return [];
  }
  const items =
    typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : [];
  const pods: K8sPodInfo[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const obj = item as Record<string, unknown>;
    const meta =
      typeof obj.metadata === "object" && obj.metadata !== null
        ? (obj.metadata as Record<string, unknown>)
        : {};
    const spec =
      typeof obj.spec === "object" && obj.spec !== null ? (obj.spec as Record<string, unknown>) : {};
    const status =
      typeof obj.status === "object" && obj.status !== null
        ? (obj.status as Record<string, unknown>)
        : {};
    const statuses = Array.isArray(status.containerStatuses) ? status.containerStatuses : [];
    const specContainers = Array.isArray(spec.containers) ? spec.containers : [];
    let readyContainers = 0;
    let restarts = 0;
    for (const cs of statuses) {
      if (typeof cs !== "object" || cs === null) continue;
      const row = cs as Record<string, unknown>;
      if (row.ready === true) readyContainers += 1;
      if (typeof row.restartCount === "number" && Number.isFinite(row.restartCount)) {
        restarts += Math.max(0, Math.floor(row.restartCount));
      }
    }
    const totalContainers = Math.max(specContainers.length, statuses.length);
    pods.push({
      name: typeof meta.name === "string" ? meta.name : "",
      namespace: typeof meta.namespace === "string" ? meta.namespace : "",
      phase: typeof status.phase === "string" ? status.phase : "Unknown",
      ready: `${readyContainers}/${totalContainers}`,
      readyContainers,
      totalContainers,
      restarts,
      nodeName: typeof spec.nodeName === "string" ? spec.nodeName : null,
      podIP: typeof status.podIP === "string" ? status.podIP : null,
      startTime: typeof status.startTime === "string" ? status.startTime : null,
    });
    if (pods.length >= MAX_K8S_PODS) break;
  }
  return pods;
}

export interface K8sPodsInput {
  cwd?: string;
  namespace?: string;
  allNamespaces?: boolean;
  timeoutMs?: number;
}

export interface K8sLogsInput {
  pod: string;
  cwd?: string;
  namespace?: string;
  container?: string;
  tail?: number;
  previous?: boolean;
  timestamps?: boolean;
  timeoutMs?: number;
}

export interface K8sLogsResult {
  available: boolean;
  installed: boolean;
  ok: boolean;
  pod: string;
  namespace: string | null;
  container: string | null;
  exitCode: number | null;
  timedOut: boolean;
  lines: string[];
  lineCount: number;
  text: string;
  truncated: boolean;
  error: string | null;
}

export interface K8sEventInfo {
  type: string;
  reason: string;
  message: string;
  namespace: string | null;
  kind: string | null;
  name: string | null;
  count: number;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
}

export interface K8sEventsResult {
  available: boolean;
  installed: boolean;
  ok: boolean;
  namespace: string | null;
  events: K8sEventInfo[];
  count: number;
  exitCode: number | null;
  timedOut: boolean;
  error: string | null;
}

/** Parse `kubectl get events -o json` into compact event rows. */
export function parseKubectlEvents(stdout: string): K8sEventInfo[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(stdout ?? ""));
  } catch {
    return [];
  }
  const items =
    typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : [];
  const events: K8sEventInfo[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const obj = item as Record<string, unknown>;
    const meta =
      typeof obj.metadata === "object" && obj.metadata !== null
        ? (obj.metadata as Record<string, unknown>)
        : {};
    const involved =
      typeof obj.involvedObject === "object" && obj.involvedObject !== null
        ? (obj.involvedObject as Record<string, unknown>)
        : {};
    events.push({
      type: typeof obj.type === "string" ? obj.type : "",
      reason: typeof obj.reason === "string" ? obj.reason : "",
      message: typeof obj.message === "string" ? obj.message.slice(0, 500) : "",
      namespace:
        typeof involved.namespace === "string"
          ? involved.namespace
          : typeof meta.namespace === "string"
            ? meta.namespace
            : null,
      kind: typeof involved.kind === "string" ? involved.kind : null,
      name: typeof involved.name === "string" ? involved.name : null,
      count:
        typeof obj.count === "number" && Number.isFinite(obj.count)
          ? Math.max(0, Math.floor(obj.count))
          : 1,
      firstTimestamp:
        typeof obj.firstTimestamp === "string"
          ? obj.firstTimestamp
          : typeof obj.eventTime === "string"
            ? obj.eventTime
            : null,
      lastTimestamp:
        typeof obj.lastTimestamp === "string"
          ? obj.lastTimestamp
          : typeof obj.eventTime === "string"
            ? obj.eventTime
            : null,
    });
    if (events.length >= MAX_K8S_EVENTS) break;
  }
  return events;
}

export interface K8sRolloutStatusResult {
  available: boolean;
  installed: boolean;
  ok: boolean;
  kind: K8sWorkloadKind | null;
  name: string | null;
  namespace: string | null;
  status: "complete" | "failed" | "unavailable";
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  error: string | null;
}

export interface InfraToolsOptions {
  defaultCwd?: string;
  env?: NodeJS.ProcessEnv;
  runSpawn?: InfraSpawnFn;
}

/**
 * Read-mostly Docker Compose / Kubernetes command wrappers. Every command is
 * spawned with an explicit argv (never a shell); missing CLIs report
 * `installed: false` / `available: false` honestly. Mutating compose actions
 * require `confirm: true`.
 */
export class InfraTools {
  private readonly defaultCwd: string | undefined;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly runSpawnFn: InfraSpawnFn;

  constructor(opts: InfraToolsOptions = {}) {
    this.defaultCwd = opts.defaultCwd;
    this.env = opts.env;
    this.runSpawnFn = opts.runSpawn ?? runSpawnCapture;
  }

  private spawn(
    cmd: string,
    args: string[],
    input: { cwd?: string; timeoutMs?: number },
  ): Promise<SpawnCaptureResult> {
    const cwd = input.cwd ?? this.defaultCwd;
    const opts: { cwd?: string; timeoutMs: number; env?: NodeJS.ProcessEnv } = {
      timeoutMs: input.timeoutMs ?? 20_000,
      ...(cwd ? { cwd } : {}),
      ...(this.env ? { env: this.env } : {}),
    };
    return this.runSpawnFn(cmd, args, opts);
  }

  async dockerComposeStatus(
    input: { cwd?: string; file?: string; all?: boolean; timeoutMs?: number } = {},
  ): Promise<DockerComposeStatusResult> {
    const cwd = input.cwd ?? this.defaultCwd ?? null;
    const file = cleanArg(input.file, "file", 1024);
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 120_000, 20_000);
    const args = [...composeBaseArgs({ ...(file ? { file } : {}) }), "ps", "--format", "json"];
    if (input.all === false) args.push("--all");
    const res = await this.spawn("docker", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("docker", res)) {
      return {
        available: false,
        installed: false,
        ok: false,
        cwd,
        file,
        services: [],
        count: 0,
        running: 0,
        exitCode: res.code,
        timedOut: false,
        durationMs: res.durationMs,
        error: "docker CLI not installed",
      };
    }
    const services = parseDockerComposePs(res.stdout);
    const timedOut = res.timedOut;
    const ok = !timedOut && res.code === 0;
    return {
      available: true,
      installed: true,
      ok,
      cwd,
      file,
      services,
      count: services.length,
      running: services.filter((s) => s.running).length,
      exitCode: res.code,
      timedOut,
      durationMs: res.durationMs,
      error: ok
        ? null
        : timedOut
          ? "docker compose ps timed out"
          : res.stderr.trim().slice(0, 500) || `docker compose ps exited with code ${res.code ?? -1}`,
    };
  }

  async dockerComposeAction(input: DockerComposeActionInput): Promise<DockerComposeActionResult> {
    const action = String(input.action ?? "").trim().toLowerCase();
    if (!["up", "down", "restart"].includes(action)) {
      throw new InfraToolError(400, "invalid_action", 'action must be "up", "down", or "restart"');
    }
    if (input.confirm !== true) {
      throw new InfraToolError(
        400,
        "confirm_required",
        "docker_compose_action requires explicit confirm: true",
      );
    }
    const file = cleanArg(input.file, "file", 1024);
    const projectName = cleanArg(input.projectName, "projectName", 128);
    if (projectName && !isValidComposeName(projectName)) {
      throw new InfraToolError(400, "invalid_project_name", "invalid compose projectName");
    }
    const servicesInput = Array.isArray(input.services) ? input.services : [];
    const services: string[] = [];
    for (const raw of servicesInput.slice(0, 32)) {
      const name = String(raw ?? "").trim();
      if (!isValidComposeName(name)) {
        throw new InfraToolError(400, "invalid_service", `invalid compose service: ${name || "(empty)"}`);
      }
      if (!services.includes(name)) services.push(name);
    }
    const args = [
      ...composeBaseArgs({
        ...(file ? { file } : {}),
        ...(projectName ? { projectName } : {}),
      }),
      action,
    ];
    if (action === "up") args.push("-d");
    if (services.length > 0) args.push(...services);
    const cwd = input.cwd ?? this.defaultCwd;
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 120_000, 60_000);
    const res = await this.spawn("docker", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("docker", res)) {
      return {
        ok: false,
        available: false,
        installed: false,
        action,
        exitCode: res.code,
        timedOut: false,
        durationMs: res.durationMs,
        stdout: "",
        stderr: "",
        error: "docker CLI not installed",
      };
    }
    const ok = !res.timedOut && res.code === 0;
    return {
      ok,
      available: true,
      installed: true,
      action,
      exitCode: res.code,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      stdout: boundedTail(res.stdout),
      stderr: boundedTail(res.stderr, 4_000),
      error: ok
        ? null
        : res.timedOut
          ? `docker compose ${action} timed out`
          : res.stderr.trim().slice(0, 500) ||
            `docker compose ${action} exited with code ${res.code ?? -1}`,
    };
  }

  async k8sPods(input: K8sPodsInput = {}): Promise<K8sPodsResult> {
    const namespace = cleanArg(input.namespace, "namespace", 253);
    if (namespace && !isValidK8sName(namespace)) {
      throw new InfraToolError(400, "invalid_namespace", "invalid Kubernetes namespace");
    }
    const allNamespaces = input.allNamespaces === true || !namespace;
    const args = ["get", "pods", "-o", "json"];
    if (allNamespaces) args.push("--all-namespaces");
    else if (namespace) args.push("--namespace", namespace);
    const cwd = input.cwd ?? this.defaultCwd;
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 60_000, 20_000);
    const res = await this.spawn("kubectl", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("kubectl", res)) {
      return {
        available: false,
        installed: false,
        ok: false,
        namespace,
        allNamespaces,
        pods: [],
        count: 0,
        exitCode: res.code,
        timedOut: false,
        durationMs: res.durationMs,
        error: "kubectl CLI not installed",
      };
    }
    const pods = parseKubectlPods(res.stdout);
    const ok = !res.timedOut && res.code === 0;
    return {
      available: true,
      installed: true,
      ok: ok || pods.length > 0,
      namespace,
      allNamespaces,
      pods,
      count: pods.length,
      exitCode: res.code,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
      error: ok
        ? null
        : res.timedOut
          ? "kubectl get pods timed out"
          : res.stderr.trim().slice(0, 500) || `kubectl get pods exited with code ${res.code ?? -1}`,
    };
  }

  async k8sLogs(input: K8sLogsInput): Promise<K8sLogsResult> {
    const pod = String(input.pod ?? "").trim();
    if (!isValidK8sName(pod)) {
      throw new InfraToolError(400, "invalid_pod", "invalid Kubernetes pod name");
    }
    const namespace = cleanArg(input.namespace, "namespace", 253);
    if (namespace && !isValidK8sName(namespace)) {
      throw new InfraToolError(400, "invalid_namespace", "invalid Kubernetes namespace");
    }
    const container = cleanArg(input.container, "container", 253);
    const tail = clampInt(input.tail, 1, 2_000, 200);
    const args = ["logs", pod, "--tail", String(tail)];
    if (namespace) args.push("--namespace", namespace);
    if (container) args.push("--container", container);
    if (input.previous === true) args.push("--previous");
    if (input.timestamps === true) args.push("--timestamps");
    const cwd = input.cwd ?? this.defaultCwd;
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 60_000, 20_000);
    const res = await this.spawn("kubectl", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("kubectl", res)) {
      return {
        available: false,
        installed: false,
        ok: false,
        pod,
        namespace,
        container,
        exitCode: res.code,
        timedOut: false,
        lines: [],
        lineCount: 0,
        text: "",
        truncated: false,
        error: "kubectl CLI not installed",
      };
    }
    const combined = [res.stdout, res.stderr].filter((part) => part.length > 0).join("\n");
    const truncated = combined.length > MAX_INFRA_OUTPUT_CHARS;
    const text = truncated ? combined.slice(-MAX_INFRA_OUTPUT_CHARS) : combined;
    const lines = text ? text.replace(/\r/g, "").replace(/\n+$/, "").split("\n") : [];
    const ok = !res.timedOut && res.code === 0;
    return {
      available: true,
      installed: true,
      ok,
      pod,
      namespace,
      container,
      exitCode: res.code,
      timedOut: res.timedOut,
      lines,
      lineCount: lines.length,
      text,
      truncated,
      error: ok
        ? null
        : res.timedOut
          ? "kubectl logs timed out"
          : res.stderr.trim().slice(0, 500) || `kubectl logs exited with code ${res.code ?? -1}`,
    };
  }

  async k8sEvents(input: { cwd?: string; namespace?: string; timeoutMs?: number } = {}): Promise<K8sEventsResult> {
    const namespace = cleanArg(input.namespace, "namespace", 253);
    if (namespace && !isValidK8sName(namespace)) {
      throw new InfraToolError(400, "invalid_namespace", "invalid Kubernetes namespace");
    }
    const args = ["get", "events", "-o", "json"];
    if (namespace) args.push("--namespace", namespace);
    else args.push("--all-namespaces");
    const cwd = input.cwd ?? this.defaultCwd;
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 60_000, 20_000);
    const res = await this.spawn("kubectl", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("kubectl", res)) {
      return {
        available: false,
        installed: false,
        ok: false,
        namespace,
        events: [],
        count: 0,
        exitCode: res.code,
        timedOut: false,
        error: "kubectl CLI not installed",
      };
    }
    const events = parseKubectlEvents(res.stdout);
    const ok = !res.timedOut && res.code === 0;
    return {
      available: true,
      installed: true,
      ok: ok || events.length > 0,
      namespace,
      events,
      count: events.length,
      exitCode: res.code,
      timedOut: res.timedOut,
      error: ok
        ? null
        : res.timedOut
          ? "kubectl get events timed out"
          : res.stderr.trim().slice(0, 500) || `kubectl get events exited with code ${res.code ?? -1}`,
    };
  }

  async k8sRolloutStatus(input: {
    kind: string;
    name: string;
    cwd?: string;
    namespace?: string;
    timeoutMs?: number;
  }): Promise<K8sRolloutStatusResult> {
    const kindRaw = String(input.kind ?? "").trim().toLowerCase();
    const kind = (kindRaw === "deploy" ? "deployment" : kindRaw) as K8sWorkloadKind;
    const namespace = cleanArg(input.namespace, "namespace", 253);
    if (namespace && !isValidK8sName(namespace)) {
      throw new InfraToolError(400, "invalid_namespace", "invalid Kubernetes namespace");
    }
    const name = String(input.name ?? "").trim();
    if (!isValidK8sName(name)) {
      throw new InfraToolError(400, "invalid_workload_name", "invalid Kubernetes workload name");
    }
    if (!K8S_KINDS.includes(kind)) {
      throw new InfraToolError(400, "invalid_kind", 'kind must be "deployment", "statefulset", or "daemonset"');
    }
    const args = ["rollout", "status", `${kind}/${name}`];
    if (namespace) args.push("--namespace", namespace);
    const cwd = input.cwd ?? this.defaultCwd;
    const timeoutMs = clampInt(input.timeoutMs, 1_000, 120_000, 30_000);
    const res = await this.spawn("kubectl", args, { ...(cwd ? { cwd } : {}), timeoutMs });
    if (spawnMissingCli("kubectl", res)) {
      return {
        available: false,
        installed: false,
        ok: false,
        kind,
        name,
        namespace,
        status: "unavailable",
        exitCode: res.code,
        timedOut: false,
        stdout: "",
        stderr: "",
        error: "kubectl CLI not installed",
      };
    }
    const ok = !res.timedOut && res.code === 0;
    return {
      available: true,
      installed: true,
      ok,
      kind,
      name,
      namespace,
      status: ok ? "complete" : "failed",
      exitCode: res.code,
      timedOut: res.timedOut,
      stdout: boundedTail(res.stdout, 4_000),
      stderr: boundedTail(res.stderr, 2_000),
      error: ok
        ? null
        : res.timedOut
          ? "kubectl rollout status timed out"
          : res.stderr.trim().slice(0, 500) ||
            `kubectl rollout status exited with code ${res.code ?? -1}`,
    };
  }
}

export { dirname as _infraDirname };
