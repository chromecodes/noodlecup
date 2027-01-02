import {
  buildWsUrlForBase,
  getNativeAuthHeaders,
  getNativeServerUrl,
  isCapacitorNative,
  resolveApiUrl,
} from "./lib/mobileConnection.js";
import type {
  McpServerRecordExtended,
  McpServerCreateInput,
  McpServerPatchExtended,
  McpServerPatchInput,
  McpOauthHealthSnapshot,
  McpOauthDiscoverResult,
  McpOauthStartResult,
  McpExposeRotateResult,
  McpExposeStatus,
  McpImportCandidate,
  McpPresetRecord,
  DbConnectionInput,
  DbConnectionRecord,
  DbTestResult,
  ScheduledTaskInput,
  ScheduledTaskRecord,
  SecretRequestRecord,
  SecretRequestStatus,
  ServiceCreateInput,
  ServiceInstanceRecord,
  ServiceLogsResult,
  SshConfigAlias,
  SshHostInput,
  SshHostRecord,
  SshTestResult,
  TailscaleStatus,
} from "./lib/connectionsTypes.js";
import type {
  ApiCollectionRecord,
  ApiRequestInput,
  ApiRequestRecord,
  ApiRequestRunResult,
  DockerComposeStatusResult,
  InstalledPluginRecord,
  K8sLogsResult,
  K8sStatusResult,
  DbQueryResult,
  DbTableSummary,
  McpOauthClient,
  MeshNode,
  MeshPreauthKeyResult,
  MeshSettings,
  MeshSettingsInput,
  MeshStatus,
  PluginInstallInput,
  PluginMarketplaceEntry,
  PluginMarketplaceRecord,
  PluginSkillResult,
  PrWatchInput,
  PrWatchRecord,
  ProcessListResult,
  ProcessOutputResult,
  ProjectDevScript,
  ProjectFileContent,
  TestRunInput,
  TestRunKind,
  TestRunRecord,
  ThreadMcpOverrideInput,
  ThreadMcpOverrideRow,
  PerfSmokeInput,
  PerfSmokeResult,
  BundleSizeInput,
  BundleSizeResult,
  TestRunWithResult,
} from "./lib/phaseT9Types.js";
import type {
  SessionImportItem,
  SessionImportResponse,
  SessionImportSource,
  SessionPreviewResponse,
  SessionScanResponse,
} from "./lib/sessionImport.js";
import type {
  BenchmarkResponse,
  BenchmarkSourceQueryValue,
  BenchmarkSourceStatus,
  LocalBenchmarkResponse,
  LocalBenchmarkSourceId,
  LocalBenchmarkSourceInfo,
  ModelRatingRecord,
  ModelRatingsResponse,
  RatingTaskKind,
  UpsertModelRatingInput,
  BrowserDriverSource,
  BrowserExtensionPairResult,
  BrowserExtensionStatus,
  BrowserNavigateInput,
  BrowserPolicy,
  BrowserRecipe,
  BrowserSessionState,
  BrowserTabInfo,
  BrowserTakeoverEvent,
  BrowserUsageSummary,
  CalendarEventRecord,
  CalendarFeedItem,
  CloneProjectInput,
  CreateBrowserRecipeInput,
  CreateCalendarEventInput,
  CreateMemoryInput,
  CreateNoteInput,
  CreateProfileInput,
  CreateProjectInput,
  CreateThreadInput,
  FsEntry,
  FsListResponse,
  FsMkdirInput,
  GitCommitDetail,
  GitStatus,
  McpServerTestResult,
  NoteRecord,
  OpenInAppInput,
  PatchNoteInput,
  PatchProfileInput,
  PatchProjectInput,
  PatchThreadInput,
  ProfileDiscovery,
  ProfileRecord,
  ProjectGitDiff,
  ProjectGitGraph,
  ProjectGitInfo,
  ProjectGitPrs,
  ProjectGitBranches,
  HealthMonitorRecord,
  CreateHealthMonitorInput,
  PatchHealthMonitorInput,
  PatchCalendarEventInput,
  ProjectGraph,
  ProjectGraphContext,
  ProjectMemoryRecord,
  ProjectRecord,
  SkillRecord,
  SnoozeThreadInput,
  ThreadEventRecord,
  ThreadRecord,
  ThreadSettings,
  ThreadStats,
  TimeNowSnapshot,
  TimeSettings,
  UpdateBrowserRecipeInput,
  UsageRange,
  UsageSummary,
  VaultFile,
  VaultSource,
  VaultTreeNode,
} from "@noodlecup/domain";

export interface HarnessCapabilities {
  manualCompaction: boolean;
  contextUsage: boolean;
  fork: boolean;
  editMessage: boolean;
}

export interface HarnessInfo {
  harnessId: string;
  displayName: string;
  capabilities: HarnessCapabilities;
  authMethods: Array<{
    id: string;
    label: string;
    kind: string;
    envVarOptions?: string[];
    supportsNoBrowser?: boolean;
    interactivePty?: boolean;
  }>;
}

export interface ThreadContext {
  profileId: string;
  harnessSessionId: string | null;
  usedTokens: number | null;
  limitTokens: number | null;
  usedPct: number | null;
  /** True when usage/limit are estimated (model window + ~4 chars/token), not harness-reported. */
  estimated?: boolean;
  lastCompactedAt: number | null;
  capabilities: HarnessCapabilities;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    public readonly bodyText: string,
    public readonly json: Record<string, unknown> | null,
  ) {
    super(`API ${path} failed (${status}): ${bodyText}`);
    this.name = "ApiError";
  }
}

/**
 * True when a Track A (§3) endpoint is not implemented yet on this server:
 * a clean 404 (unknown route → `{ error: "not found" }`), 501, or a hard
 * network failure. Callers treat this as "graceful degradation" — local
 * fallbacks instead of error toasts.
 */
export function isMissingEndpoint(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 404 || e.status === 501;
  return e instanceof TypeError; // fetch() rejects with TypeError on network failure
}

/** Result wrapper for optional Track A endpoints: `data` on success, `null` when unsupported. */
export type Optional<T> = { ok: true; data: T } | { ok: false; data: null };

/**
 * Honest result of `tailscale serve` on/off. The server answers 200 even when
 * the CLI fails (`ok: false` + `error`), so callers MUST check `ok`.
 */
export interface TailscaleServeOutcome {
  ok: boolean;
  serveUrl: string | null;
  output: string;
  error: string | null;
}

/** Noodlecup Mobile v2 E2EE relay admin views (desktop loopback only). */
export type RelayConnectionState =
  | "disabled"
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export interface RelayStatusView {
  enabled: boolean;
  relayUrl: string;
  defaultRelayUrl: string;
  isCustomRelay: boolean;
  roomId: string;
  epoch: number;
  state: RelayConnectionState;
  pairedDeviceCount: number;
  activeSessionCount: number;
  sas: string | null;
  lastError: string | null;
}

export interface RelayConfigView {
  enabled: boolean;
  relayUrl: string;
  defaultRelayUrl: string;
  isCustomRelay: boolean;
  roomId: string;
  epoch: number;
  updatedAt: number;
}

export interface RelayPairingView {
  pairingId: string;
  /** Full noodlecup-mobile://pair link; secrets ride in the #fragment. */
  link: string;
  expiresAt: number;
  sas: string;
  roomId: string;
  epoch: number;
}

export interface RelayDeviceView {
  id: string;
  label: string;
  epoch: number;
  scopes: string[];
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface RelayConfigPatchInput {
  enabled?: boolean;
  relayUrl?: string | null;
  rotateRoom?: boolean;
}

export interface RelayRevokeOutcome {
  ok: boolean;
  id: string;
  revoked: boolean;
  epoch: number;
}

async function optional<T>(promise: Promise<T>): Promise<Optional<T>> {
  try {
    return { ok: true, data: await promise };
  } catch (e: unknown) {
    if (isMissingEndpoint(e)) return { ok: false, data: null };
    throw e; // genuine server errors (400/409/500…) still surface to callers
  }
}

/** `req` wrapped in `optional()`: typed JSON calls with missing-endpoint degradation. */
async function optionalReq<T>(method: string, path: string, body?: unknown): Promise<Optional<T>> {
  return optional(req<T>(method, path, body));
}

const UNAUTHORIZED_EXEMPT_PATHS = new Set(["/api/mobile/pair", "/api/mobile/unpair"]);
let unauthorizedHandler: ((path: string) => void) | null = null;

/**
 * Register (or clear) the global HTTP 401 handler used to return revoked or
 * unauthenticated remote clients to pairing. Pairing/unpairing endpoints are
 * exempt so their errors remain inline.
 */
export function setUnauthorizedHandler(handler: ((path: string) => void) | null): void {
  unauthorizedHandler = handler;
}

function maybeNotifyUnauthorized(status: number, path: string): void {
  if (status !== 401 || !unauthorizedHandler) return;
  const pathname = path.split("?")[0] ?? path;
  if (UNAUTHORIZED_EXEMPT_PATHS.has(pathname)) return;
  unauthorizedHandler(path);
}

/** Raw-text GET (never JSON-parses the body); same missing-endpoint degradation as `optional`. */
async function reqTextRaw(path: string): Promise<string> {
  const authHeaders = getNativeAuthHeaders();
  const res = await fetch(resolveApiUrl(path), {
    credentials: "same-origin",
    ...(Object.keys(authHeaders).length > 0 ? { headers: authHeaders } : {}),
  });
  if (!res.ok) {
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
    maybeNotifyUnauthorized(res.status, path);
    throw new ApiError(res.status, `GET ${path}`, text, json);
  }
  return res.text();
}

async function optionalText(path: string): Promise<Optional<string>> {
  try {
    return { ok: true, data: await reqTextRaw(path) };
  } catch (e: unknown) {
    if (isMissingEndpoint(e)) return { ok: false, data: null };
    throw e;
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    ...getNativeAuthHeaders(),
    ...(body !== undefined ? { "content-type": "application/json" } : {}),
  };
  const res = await fetch(resolveApiUrl(path), {
    method,
    credentials: "same-origin",
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
    maybeNotifyUnauthorized(res.status, path);
    throw new ApiError(res.status, `${method} ${path}`, text, json);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface HarnessVersionInfo {
  harnessId: string;
  displayName: string;
  binary: string;
  installed: boolean;
  version: string | null;
  canUpdate: boolean;
  updateHint: string;
  error: string | null;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  updateNotice?: string | null;
  updateSource?: "cli" | "session" | null;
  updateDetectedAt?: number | null;
}

export type AppUpdateStatusKind =
  | "up_to_date"
  | "update_available"
  | "no_releases"
  | "unavailable"
  | "disabled";

export interface AppUpdateStatus {
  status: AppUpdateStatusKind;
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  checkedAt: number;
  message: string;
  cached: boolean;
}

export interface HarnessUpdateResult {
  ok: boolean;
  harnessId: string;
  previousVersion: string | null;
  newVersion: string | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export interface ThreadEventsPage {
  events: ThreadEventRecord[];
  hasMore: boolean;
  oldestSeq: number | null;
  newestSeq: number | null;
  totalCount: number;
  loadedResponses: number;
  loadedBytes: number;
  mode: "responses" | "single_loop";
}

export interface HarnessBatchUpdateResult {
  ok: boolean;
  results: HarnessUpdateResult[];
}

// ---- 0.1 integration wiring: tool profiles + event webhooks (server views) ----

export type WebhookProviderView = "generic" | "github" | "sentry";

/** Client-facing webhook source metadata — `secretRef` and values never leave the server. */
export interface WebhookSourceView {
  id: string;
  name: string;
  provider: WebhookProviderView;
  enabled: boolean;
  /** Event allowlist; empty array means "all events". */
  eventAllowlist: string[];
  /** Secret existence only — the secret value is never surfaced. */
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WebhookSourcesResponse {
  sources: WebhookSourceView[];
}

export interface WebhookSourceCreateInput {
  name: string;
  provider: WebhookProviderView;
  /** Write-only: stored in the SecretStore, never echoed back. */
  secret: string;
  enabled?: boolean;
  eventAllowlist?: string[];
}

export interface WebhookSourcePatchInput {
  name?: string;
  provider?: WebhookProviderView;
  /** Write-only rotation: stored in the SecretStore, never echoed back. */
  secret?: string;
  enabled?: boolean;
  eventAllowlist?: string[] | null;
}

/** Live per-profile summary from `GET /api/mcp/tool-profiles` (server-computed). */
export interface ToolProfileSummaryView {
  id: string;
  label: string;
  description: string;
  count: number;
  total: number;
  /** Honest approximate prompt tokens for the enabled tool schemas (`~` estimate). */
  estTokens: number;
  fullEstTokens: number;
  reductionPct: number;
}

export interface ToolProfilesResponse {
  profiles: ToolProfileSummaryView[];
}

// ---- Time & Date settings + calendar events (time-date-calendar blueprint §5) ----

export interface TimeSettingsResponse {
  settings: TimeSettings;
  detectedTimezone: string;
  effective: TimeSettings;
}

export interface TimeNowResponse {
  snapshot: TimeNowSnapshot;
  settings: TimeSettings;
}

export interface CalendarEventsResponse {
  events: CalendarEventRecord[];
  items: CalendarFeedItem[];
  schedules: ScheduledTaskRecord[];
  time: TimeNowSnapshot;
  window: { fromMs: number | null; toMs: number | null };
}

export interface TtsEngineStatus {
  engine: "kokoro";
  available: boolean;
  ready: boolean;
  installed: boolean;
  starting: boolean;
  managed: boolean;
  url: string;
  voices: string[];
  defaultVoice: string | null;
  error: string | null;
}

export interface TtsSynthesizeRequest {
  text: string;
  voice?: string;
  speed?: number;
  jobId?: string;
  signal?: AbortSignal;
}

/** One live listening TCP port (mirrors server `ListeningPortRecord`; listening-ports blueprint). */
export interface ListeningPortRecord {
  port: number;
  bind: string;
  protocol: "tcp" | "tcp6";
  pid: number | null;
  processName: string | null;
  isSelf: boolean;
  serviceId: string | null;
  serviceName: string | null;
  url: string | null;
}

export interface ListeningPortsResult {
  ports: ListeningPortRecord[];
}

export const api = {
  // ---- Local Kokoro TTS daemon proxy (docs/local-kokoro-tts-blueprint.md) ----
  ttsStatus: () => req<TtsEngineStatus>("GET", "/api/tts/status"),
  synthesizeTts: async (input: TtsSynthesizeRequest): Promise<Blob> => {
    const headers: Record<string, string> = {
      ...getNativeAuthHeaders(),
      "content-type": "application/json",
    };
    const body: Record<string, unknown> = { text: input.text };
    if (input.voice) body.voice = input.voice;
    if (typeof input.speed === "number") body.speed = input.speed;
    if (input.jobId) body.jobId = input.jobId;
    const res = await fetch(resolveApiUrl("/api/tts/synthesize"), {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify(body),
      signal: input.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
      maybeNotifyUnauthorized(res.status, "/api/tts/synthesize");
      throw new ApiError(res.status, "POST /api/tts/synthesize", text, json);
    }
    return res.blob();
  },
  cancelTts: (jobId: string) =>
    req<{ cancelled: boolean }>("DELETE", `/api/tts/synthesize?job_id=${encodeURIComponent(jobId)}`),

  harnesses: () => req<HarnessInfo[]>("GET", "/api/harnesses"),
  harnessVersions: () => optionalReq<HarnessVersionInfo[]>("GET", "/api/harnesses/versions"),
  updateHarness: (harnessId: string) =>
    req<HarnessUpdateResult>("POST", `/api/harnesses/${encodeURIComponent(harnessId)}/update`, {}),
  updateAllHarnesses: () => req<HarnessBatchUpdateResult>("POST", "/api/harnesses/update-all", {}),
  appUpdateCheck: (refresh = false) =>
    optionalReq<AppUpdateStatus>("GET", `/api/app/update-check${refresh ? "?refresh=1" : ""}`),
  health: () => req<{ ok: boolean; secretBackend: string }>("GET", "/api/health"),
  projects: () => req<ProjectRecord[]>("GET", "/api/projects"),
  createProject: (b: CreateProjectInput) => req<ProjectRecord>("POST", "/api/projects", b),
  cloneProject: (b: CloneProjectInput) => req<ProjectRecord>("POST", "/api/projects/clone", b),
  threadSettings: () => req<ThreadSettings>("GET", "/api/settings/threads"),
  updateThreadSettings: (b: ThreadSettings) => req<ThreadSettings>("PUT", "/api/settings/threads", b),

  // ---- Time & Date settings + calendar events (time-date-calendar blueprint §5) ----
  timeNow: () => req<TimeNowResponse>("GET", "/api/time/now"),
  timeSettings: () => req<TimeSettingsResponse>("GET", "/api/settings/time"),
  updateTimeSettings: (b: TimeSettings) =>
    req<TimeSettingsResponse>("PUT", "/api/settings/time", b),
  listCalendarEvents: (
    opts: { from?: number; to?: number; projectId?: string; threadId?: string; includeSchedules?: boolean } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.from !== undefined) params.set("from", String(Math.floor(opts.from)));
    if (opts.to !== undefined) params.set("to", String(Math.floor(opts.to)));
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.threadId) params.set("threadId", opts.threadId);
    if (opts.includeSchedules === false) params.set("includeSchedules", "0");
    const qs = params.toString();
    return req<CalendarEventsResponse>("GET", qs ? `/api/calendar/events?${qs}` : "/api/calendar/events");
  },
  createCalendarEvent: (b: CreateCalendarEventInput) =>
    req<CalendarEventRecord>("POST", "/api/calendar/events", b),
  patchCalendarEvent: (id: string, b: PatchCalendarEventInput) =>
    req<CalendarEventRecord>("PATCH", `/api/calendar/events/${encodeURIComponent(id)}`, b),
  deleteCalendarEvent: (id: string, cancelSchedule = false) =>
    req<{ ok: true; scheduleCancelled: boolean }>(
      "DELETE",
      `/api/calendar/events/${encodeURIComponent(id)}${cancelSchedule ? "?cancelSchedule=1" : ""}`,
    ),
  patchProject: (id: string, b: PatchProjectInput) => req<ProjectRecord>("PATCH", `/api/projects/${id}`, b),
  deleteProject: (id: string) => req<void>("DELETE", `/api/projects/${id}`),
  projectGit: (id: string) => req<ProjectGitInfo>("GET", `/api/projects/${id}/git`),
  /** Working-tree diff: per-file counts + bounded patches (huge diffs truncate). */
  projectGitDiff: (projectId: string) =>
    req<ProjectGitDiff>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/diff`),
  /** Launch VS Code / Cursor / Zed / the OS file manager on the project root. */
  openProjectInApp: (projectId: string, app: OpenInAppInput["app"]) =>
    req<{ ok: true; app: OpenInAppInput["app"] }>("POST", `/api/projects/${encodeURIComponent(projectId)}/open-in`, { app }),
  /** Local git branches + current HEAD for a project root (non-git roots are fine). */
  projectBranches: (projectId: string) =>
    req<ProjectGitBranches>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/branches`),
  /** Full git state: branch, dirty summary, ahead/behind, worktree, branches. */
  projectGitStatus: (projectId: string) =>
    req<GitStatus>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/status`),
  /** History graph: topo-ordered commits, branches, and worktrees (limit 10-500, default 80). */
  projectGitGraph: (projectId: string, opts?: { limit?: number; branch?: string }) => {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.branch) params.set("branch", opts.branch);
    const qs = params.toString();
    return req<ProjectGitGraph>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/git/graph${qs ? `?${qs}` : ""}`,
    );
  },
  /** Real pull requests via `gh` (honest `available:false` when gh/repo can't answer). */
  projectGitPrs: (projectId: string, opts?: { refresh?: boolean }) =>
    req<ProjectGitPrs>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/git/prs${opts?.refresh ? "?refresh=1" : ""}`,
    ),
  /** One commit's full detail: parents, refs, changed files, bounded patch. */
  projectGitCommitDetail: (projectId: string, hash: string) =>
    req<GitCommitDetail>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/git/commits/${encodeURIComponent(hash)}`,
    ),
  /** Switch branches; rejects a dirty working tree with 409. Returns fresh status. */
  checkoutProjectBranch: (projectId: string, branch: string) =>
    req<GitStatus>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/checkout`, { branch }),
  /** Create a local branch (checked out by default). Returns fresh status. */
  createProjectBranch: (projectId: string, name: string, checkout = true) =>
    req<GitStatus>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/branches`, { name, checkout }),
  fsList: (path?: string, showHidden = false) =>
    req<FsListResponse>("GET", `/api/fs/list?path=${encodeURIComponent(path ?? "")}&showHidden=${showHidden ? 1 : 0}`),
  fsMkdir: (b: FsMkdirInput) => req<FsEntry>("POST", "/api/fs/mkdir", b),
  profiles: () => req<ProfileRecord[]>("GET", "/api/profiles"),
  createProfile: (b: CreateProfileInput) => req<ProfileRecord>("POST", "/api/profiles", b),
  patchProfile: (id: string, b: PatchProfileInput) => req<ProfileRecord>("PATCH", `/api/profiles/${id}`, b),
  deleteProfile: (id: string, opts: boolean | { cascade?: boolean; reassignTo?: string } = false) => {
    const cascade = typeof opts === "boolean" ? opts : Boolean(opts.cascade);
    const reassignTo = typeof opts === "object" && opts.reassignTo ? opts.reassignTo : undefined;
    const qs = reassignTo
      ? `?reassignTo=${encodeURIComponent(reassignTo)}`
      : cascade
        ? "?cascade=true"
        : "";
    return req<void>("DELETE", `/api/profiles/${id}${qs}`);
  },
  setSecret: (id: string, secret: string) => req<{ ok: true }>("POST", `/api/profiles/${id}/secret`, { secret }),
  startLogin: (id: string, noBrowser?: boolean, opts?: { target?: string; method?: string }) =>
    req<{ loginId: string }>("POST", `/api/profiles/${id}/login`, {
      ...(noBrowser !== undefined ? { noBrowser } : {}),
      ...(opts?.target !== undefined ? { target: opts.target } : {}),
      ...(opts?.method !== undefined ? { method: opts.method } : {}),
    }),
  startLoginPty: (id: string, opts?: { target?: string; method?: string }) =>
    req<{ termId: string; profileId: string }>("POST", `/api/profiles/${id}/login-pty`, opts ?? {}),
  discover: (id: string) => req<ProfileDiscovery>("POST", `/api/profiles/${id}/discover`, {}),
  threads: (projectId?: string) => req<ThreadRecord[]>("GET", projectId ? `/api/threads?projectId=${encodeURIComponent(projectId)}` : "/api/threads"),
  thread: (id: string) => req<ThreadRecord>("GET", `/api/threads/${encodeURIComponent(id)}`),
  /** `projectId: null` (or omitted) creates a projectless thread; `branchName` is optional. */
  createThread: (b: CreateThreadInput) => req<ThreadRecord>("POST", "/api/threads", b),
  patchThread: (id: string, b: PatchThreadInput) => req<ThreadRecord>("PATCH", `/api/threads/${id}`, b),
  snoozeThread: (id: string, until: SnoozeThreadInput["until"]) =>
    req<ThreadRecord>("POST", `/api/threads/${id}/snooze`, { until }),
  settleThread: (id: string, settled: boolean) =>
    req<ThreadRecord>("POST", `/api/threads/${id}/settle`, { settled }),
  cancelAutoResume: (id: string) =>
    req<ThreadRecord>("POST", `/api/threads/${id}/auto-resume/cancel`, {}),
  suggestNextPrompt: (id: string) =>
    req<{ suggestion: string | null }>("POST", `/api/threads/${id}/suggest-next-prompt`, {}),
  deleteThread: (id: string) => req<void>("DELETE", `/api/threads/${id}`),
  regenerateThreadTitle: (id: string) => req<ThreadRecord>("POST", `/api/threads/${id}/regenerate-title`, {}),
  forkThread: (threadId: string, upToSeq: number, title?: string) =>
    req<ThreadRecord>("POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq, ...(title ? { title } : {}) }),
  threadStats: (id: string) => req<ThreadStats>("GET", `/api/threads/${id}/stats`),
  /**
   * Honest windowed usage summary over persisted harness `usage` events
   * (Usage module T3-popup blueprint). `tzOffsetMin` is minutes east of UTC
   * (JS `-getTimezoneOffset()`); degrades to `null` on older servers.
   */
  usageSummary: (range: UsageRange, tzOffsetMin?: number, opts?: { source?: "all" | "noodlecup" | "local"; refresh?: boolean }) => {
    const params = new URLSearchParams({ range });
    if (tzOffsetMin !== undefined && Number.isFinite(tzOffsetMin)) params.set("tzOffsetMin", String(Math.round(tzOffsetMin)));
    if (opts?.source) params.set("source", opts.source);
    if (opts?.refresh) params.set("refresh", "1");
    return optionalReq<UsageSummary>("GET", `/api/usage/summary?${params.toString()}`);
  },
  events: (threadId: string, afterSeq = 0) => req<ThreadEventRecord[]>("GET", `/api/threads/${threadId}/events?afterSeq=${afterSeq}`),
  eventsPage: (
    threadId: string,
    opts: { beforeSeq?: number | null; maxResponses?: number; maxBytes?: number; maxEvents?: number } = {},
  ) => {
    const params = new URLSearchParams({ lazy: "1" });
    if (opts.beforeSeq && opts.beforeSeq > 0) params.set("beforeSeq", String(opts.beforeSeq));
    if (opts.maxResponses && opts.maxResponses > 0) params.set("maxResponses", String(opts.maxResponses));
    if (opts.maxBytes && opts.maxBytes > 0) params.set("maxBytes", String(opts.maxBytes));
    if (opts.maxEvents && opts.maxEvents > 0) params.set("maxEvents", String(opts.maxEvents));
    return req<ThreadEventsPage>("GET", `/api/threads/${threadId}/events?${params.toString()}`);
  },
  sendMessage: (threadId: string, text: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/messages`, { text }),
  cancel: (threadId: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/cancel`, {}),
  permission: (threadId: string, reqId: string, decision: "allow" | "deny") =>
    req<{ ok: true }>("POST", `/api/threads/${threadId}/permissions/${encodeURIComponent(reqId)}`, { decision }),
  permissionAll: (threadId: string, decision: "allow" | "deny") =>
    req<{ ok: true; count: number }>("POST", `/api/threads/${threadId}/permissions/all`, { decision }),
  threadContext: (threadId: string) => req<ThreadContext>("GET", `/api/threads/${threadId}/context`),
  compactThread: (threadId: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/compact`, {}),
  resetThreadContext: (threadId: string, withHandoff = false) =>
    req<{ ok: true }>("POST", `/api/threads/${threadId}/reset-context`, { withHandoff }),

  // ---- Live browser agent (browser-agent blueprint §4) ----
  /** Full live-session state; never launches a browser (empty tabs = none yet). */
  browserState: (session = "default") =>
    req<BrowserSessionState>("GET", `/api/browser/tabs?session=${encodeURIComponent(session)}`),
  /** Policy-guarded open; launches the isolated agent browser on demand. */
  browserOpen: (url: string, session = "default", newTab = false) =>
    req<{ session: string; tab: BrowserTabInfo }>("POST", "/api/browser/open", { url, session, newTab }),
  browserNavigate: (input: BrowserNavigateInput) =>
    req<{ session: string; tab: BrowserTabInfo }>("POST", "/api/browser/navigate", input),
  browserClose: (tabId?: string, session = "default") =>
    req<void>("POST", "/api/browser/close", { session, ...(tabId !== undefined ? { tabId } : {}) }),
  /** Ends a human Take Over (paused flag clears, watchers are told). */
  browserResumeTakeover: (session = "default") =>
    req<{ ok: true; session: string; paused: false }>("POST", "/api/browser/takeover/resume", { session }),
  /** Apply a viewport preset (mobile = 390x844 @2x + touch emulation). */
  browserSetViewport: (input: {
    session?: string;
    tabId?: string;
    mode: "desktop" | "mobile" | "fullscreen";
    width?: number;
    height?: number;
  }) => req<{ ok: true; session: string; mode: string }>("POST", "/api/browser/viewport", input),
  /** Per-project (or "default" live-session) domain/SSRF policy. */
  browserPolicy: (projectId: string) =>
    req<BrowserPolicy>("GET", `/api/projects/${encodeURIComponent(projectId)}/browser-policy`),
  setBrowserPolicy: (projectId: string, policy: BrowserPolicy) =>
    req<BrowserPolicy>("PUT", `/api/projects/${encodeURIComponent(projectId)}/browser-policy`, policy),

  // ---- Browser Agent Phase 4: usage, saved recipes, extension bridge ----
  /** Current-process browser-agent counters (reset on server restart). */
  browserUsage: () => req<BrowserUsageSummary>("GET", "/api/browser/usage"),
  /** Saved recipes for a project (project-scoped first, then global). */
  browserRecipes: (projectId?: string | null) =>
    req<BrowserRecipe[]>(
      "GET",
      projectId ? `/api/browser/recipes?projectId=${encodeURIComponent(projectId)}` : "/api/browser/recipes",
    ),
  createBrowserRecipe: (b: CreateBrowserRecipeInput) =>
    req<BrowserRecipe>("POST", "/api/browser/recipes", b),
  patchBrowserRecipe: (id: string, b: UpdateBrowserRecipeInput) =>
    req<BrowserRecipe>("PATCH", `/api/browser/recipes/${encodeURIComponent(id)}`, b),
  deleteBrowserRecipe: (id: string) =>
    req<void>("DELETE", `/api/browser/recipes/${encodeURIComponent(id)}`),
  /** Extension bridge status — never includes the pairing token itself. */
  extensionStatus: () => req<BrowserExtensionStatus>("GET", "/api/browser/extension/status"),
  /** One-time loopback pairing token for the MV3 extension (5-minute TTL). */
  extensionPair: () => req<BrowserExtensionPairResult>("POST", "/api/browser/extension/pair", {}),
  /** Revoke the pending token and disconnect any active extension. */
  extensionDisconnect: () =>
    req<BrowserExtensionStatus & { ok: true }>("POST", "/api/browser/extension/disconnect", {}),
  /** Switch the browser driver source (managed Chromium vs connected extension). */
  extensionSetDriver: (source: BrowserDriverSource) =>
    req<BrowserExtensionStatus>("POST", "/api/browser/extension/driver", { source }),

  // ---- Notes (Google-Keep-style) ----
  listNotes: (opts: { archived?: boolean | "all"; tag?: string; q?: string; projectId?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.archived !== undefined) params.set("archived", opts.archived === "all" ? "all" : String(opts.archived));
    if (opts.tag) params.set("tag", opts.tag);
    if (opts.q) params.set("q", opts.q);
    if (opts.projectId) params.set("projectId", opts.projectId);
    const qs = params.toString();
    return req<NoteRecord[]>("GET", qs ? `/api/notes?${qs}` : "/api/notes");
  },
  createNote: (b: CreateNoteInput) => req<NoteRecord>("POST", "/api/notes", b),
  patchNote: (id: string, b: PatchNoteInput) => req<NoteRecord>("PATCH", `/api/notes/${encodeURIComponent(id)}`, b),
  deleteNote: (id: string) => req<void>("DELETE", `/api/notes/${encodeURIComponent(id)}`),

  // ---- Brainstorm dual-surface boards (docs/brainstorm-dual-surface-blueprint.md §5) ----
  // Read helpers degrade via `optional()` so older servers render a calm
  // "not supported yet" state; mutations surface real errors honestly.
  listBrainstorms: (opts: { projectId?: string | null; threadId?: string | null; q?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.threadId) params.set("threadId", opts.threadId);
    if (opts.q?.trim()) params.set("q", opts.q.trim());
    const qs = params.toString();
    return optionalReq<BrainstormBoardsResponse>("GET", qs ? `/api/brainstorms?${qs}` : "/api/brainstorms");
  },
  createBrainstorm: (b: BrainstormCreateInput) =>
    req<{ board: BrainstormBoardRecord }>("POST", "/api/brainstorms", b),
  getBrainstorm: (id: string) =>
    optionalReq<BrainstormBoardDetail>("GET", `/api/brainstorms/${encodeURIComponent(id)}`),
  patchBrainstorm: (id: string, b: BrainstormPatchInput) =>
    req<{ board: BrainstormBoardRecord }>("PATCH", `/api/brainstorms/${encodeURIComponent(id)}`, b),
  deleteBrainstorm: (id: string) =>
    req<void>("DELETE", `/api/brainstorms/${encodeURIComponent(id)}`),
  brainstormCompiled: (id: string, format: BrainstormCompileFormat) =>
    optionalReq<BrainstormCompiledView>(
      "GET",
      `/api/brainstorms/${encodeURIComponent(id)}/compiled?format=${encodeURIComponent(format)}`,
    ),
  createBrainstormDecision: (id: string, b: BrainstormDecisionInput) =>
    req<{ decision: BrainstormDecisionRecord }>("POST", `/api/brainstorms/${encodeURIComponent(id)}/decisions`, b),
  patchBrainstormDecision: (id: string, decisionId: string, b: BrainstormDecisionInput) =>
    req<{ decision: BrainstormDecisionRecord }>(
      "PATCH",
      `/api/brainstorms/${encodeURIComponent(id)}/decisions/${encodeURIComponent(decisionId)}`,
      b,
    ),
  deleteBrainstormDecision: (id: string, decisionId: string) =>
    req<void>("DELETE", `/api/brainstorms/${encodeURIComponent(id)}/decisions/${encodeURIComponent(decisionId)}`),
  createBrainstormTask: (id: string, b: BrainstormTaskInput) =>
    req<{ task: BrainstormTaskRecord }>("POST", `/api/brainstorms/${encodeURIComponent(id)}/tasks`, b),
  patchBrainstormTask: (id: string, taskId: string, b: BrainstormTaskInput) =>
    req<{ task: BrainstormTaskRecord }>(
      "PATCH",
      `/api/brainstorms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`,
      b,
    ),
  deleteBrainstormTask: (id: string, taskId: string) =>
    req<void>("DELETE", `/api/brainstorms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`),
  /** Books a draft task onto the real calendar; links `calendarEventId` server-side. */
  sendBrainstormTaskToCalendar: (
    id: string,
    taskId: string,
    b: { startAt: number; endAt: number; timezone?: string },
  ) =>
    req<{ task: BrainstormTaskRecord; calendarEvent: CalendarEventRecord }>(
      "POST",
      `/api/brainstorms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/send-to-calendar`,
      b,
    ),

  // ---- Vault (Obsidian-style; allowlisted roots enforced server-side) ----
  vaultTree: (source: VaultSource, opts: { projectId?: string; includeArchived?: boolean } = {}) => {
    const params = new URLSearchParams({ source });
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.includeArchived) params.set("includeArchived", "1");
    return req<VaultTreeNode>("GET", `/api/vault/tree?${params.toString()}`);
  },
  vaultFile: (source: VaultSource, path: string, projectId?: string) => {
    const params = new URLSearchParams({ source, path });
    if (projectId) params.set("projectId", projectId);
    return req<VaultFile>("GET", `/api/vault/file?${params.toString()}`);
  },
  putVaultFile: (source: VaultSource, path: string, content: string, projectId?: string) =>
    req<VaultFile>("PUT", "/api/vault/file", { source, path, content, ...(projectId ? { projectId } : {}) }),
  archiveVaultFile: (source: VaultSource, path: string, opts: { projectId?: string; confirm?: boolean } = {}) =>
    req<{ source: VaultSource; path: string; originalSource: VaultSource; originalPath: string }>(
      "POST",
      "/api/vault/archive",
      { source, path, ...(opts.projectId ? { projectId: opts.projectId } : {}), ...(opts.confirm ? { confirm: true } : {}) },
    ),
  restoreVaultFile: (path: string, opts: { projectId?: string; confirm?: boolean } = {}) =>
    req<{ source: VaultSource; path: string }>("POST", "/api/vault/restore", {
      path,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.confirm ? { confirm: true } : {}),
    }),
  deleteVaultFile: (source: VaultSource, path: string, opts: { projectId?: string; confirm?: boolean } = {}) => {
    const params = new URLSearchParams({ source, path });
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.confirm) params.set("confirm", "1");
    return req<void>("DELETE", `/api/vault/file?${params.toString()}`);
  },

  // ---- Track A chat-backend contract (m0-and-chat-backend-master-blueprint §3) ----
  // Every helper below hits a route that may not exist yet on this server.
  // GET/list helpers wrap `optional()` so 404/501/network failures resolve to
  // `{ ok: false, data: null }` instead of throwing; callers fall back to
  // local state. Mutations (queue, git writes) are used only behind explicit
  // user actions and surface real errors.

  /** Upload one attachment for a thread (base64 payload; §3 Attachments). */
  uploadAttachment: (threadId: string, b: { name: string; mimeType: string; dataBase64: string }) =>
    req<{ ok: true }>("POST", `/api/threads/${encodeURIComponent(threadId)}/attachments`, b),
  /** List attachments recorded for a thread. */
  listAttachments: (threadId: string) =>
    optionalReq<ThreadAttachmentRecord[]>("GET", `/api/threads/${encodeURIComponent(threadId)}/attachments`),

  /** Skills discoverable by the harnesses, optionally project-scoped. */
  listSkills: (projectId?: string | null) =>
    optionalReq<SkillRecord[]>(
      "GET",
      projectId ? `/api/skills?projectId=${encodeURIComponent(projectId)}` : "/api/skills",
    ),

  // ---- Unified MCP Gateway (Phase T1 blueprint) ----
  // Bodies/returns carry the Track A extended fields (headers, OAuth, tool
  // filters) as optional members so the console compiles against the current
  // domain and upgrades gracefully when Track A lands.
  listMcpServers: (projectId?: string | null) =>
    req<McpServerRecordExtended[]>(
      "GET",
      projectId ? `/api/mcp/servers?projectId=${encodeURIComponent(projectId)}` : "/api/mcp/servers",
    ),
  createMcpServer: (b: McpServerCreateInput) =>
    req<McpServerRecordExtended>("POST", "/api/mcp/servers", b),
  patchMcpServer: (id: string, b: McpServerPatchInput) =>
    req<McpServerRecordExtended>("PATCH", `/api/mcp/servers/${encodeURIComponent(id)}`, b),
  deleteMcpServer: (id: string) =>
    req<void>("DELETE", `/api/mcp/servers/${encodeURIComponent(id)}`),
  testMcpServer: (id: string) =>
    req<McpServerTestResult>("POST", `/api/mcp/servers/${encodeURIComponent(id)}/test`, {}),

  // ---- 0.1 integration wiring: tool profiles + event webhooks ----
  /** Live per-profile tool summaries computed server-side from the real built-in tool definitions. */
  toolProfiles: () => req<ToolProfilesResponse>("GET", "/api/mcp/tool-profiles"),
  /** HMAC webhook source metadata — secret values never leave the server (only `hasSecret`). */
  listWebhookSources: () => req<WebhookSourcesResponse>("GET", "/api/webhooks/sources"),
  createWebhookSource: (b: WebhookSourceCreateInput) =>
    req<WebhookSourceView>("POST", "/api/webhooks/sources", b),
  patchWebhookSource: (id: string, b: WebhookSourcePatchInput) =>
    req<WebhookSourceView>("PATCH", `/api/webhooks/sources/${encodeURIComponent(id)}`, b),
  deleteWebhookSource: (id: string) =>
    req<{ ok: true; id: string }>("DELETE", `/api/webhooks/sources/${encodeURIComponent(id)}`),

  // ---- Phase T4–T7: MCP presets, host import, OAuth, expose /mcp ----
  /** Curated MCP templates (GET list → degrades to null when unsupported). */
  listMcpPresets: () => optionalReq<McpPresetRecord[]>("GET", "/api/mcp/presets"),
  /** Structural preview of host Claude/Codex/Gemini/OpenCode configs (names/commands/URLs/key names only). */
  previewMcpImport: () => req<McpImportCandidate[]>("POST", "/api/mcp/import-preview", {}),
  /** Import the selected candidates as new server entries. */
  applyMcpImport: (candidates: McpImportCandidate[]) =>
    req<McpServerRecordExtended[]>("POST", "/api/mcp/import", { candidates }),
  /** Expose `/mcp` status (GET → degrades to null; never contains the raw token). */
  getMcpExposeStatus: () => optionalReq<McpExposeStatus>("GET", "/api/mcp/expose"),
  /** Rotates the CSPRNG bearer token; returns the one-time token exactly once. */
  rotateMcpExposeToken: () => req<McpExposeRotateResult>("POST", "/api/mcp/expose/rotate-token", {}),
  /** Updates OAuth metadata / tests the stored token ref for one server. */
  updateMcpOauthStatus: (id: string, body: McpServerPatchExtended) =>
    req<McpServerRecordExtended & { health?: McpOauthHealthSnapshot }>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(id)}/oauth/status`,
      body,
    ),
  /** Auto-discovers RFC 9728 / RFC 8414 OAuth metadata (and runs DCR when available). */
  discoverMcpOauth: (id: string, body: { registerClient?: boolean } = {}) =>
    req<McpOauthDiscoverResult>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(id)}/oauth/discover`,
      body,
    ),
  /** Starts OAuth 2.0 PKCE flow (auto-discovering / registering when possible). */
  startMcpOauth: (id: string) =>
    req<McpOauthStartResult>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(id)}/oauth/start`,
      {},
    ),
  /** Returns non-secret OAuth health snapshot (state, expiry, scopes, last error). */
  getMcpOauthHealth: (id: string) =>
    optionalReq<McpOauthHealthSnapshot>("GET", `/api/mcp/servers/${encodeURIComponent(id)}/oauth/health`),
  /** Forces a refresh-token exchange for an OAuth-connected HTTP MCP server. */
  refreshMcpOauth: (id: string) =>
    req<{ ok: true; server: McpServerRecordExtended; health: McpOauthHealthSnapshot }>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(id)}/oauth/refresh`,
      {},
    ),
  /** Clears `mcp:<id>:oauth:*` secrets (with best-effort RFC 7009 revoke) and disconnects. */
  disconnectMcpOauth: (id: string) =>
    req<void>("DELETE", `/api/mcp/servers/${encodeURIComponent(id)}/oauth`),

  // ---- Phase T4–T7: Agent secret requests ----
  listSecretRequests: (status?: SecretRequestStatus) =>
    optionalReq<SecretRequestRecord[]>(
      "GET",
      status ? `/api/secrets/requests?status=${encodeURIComponent(status)}` : "/api/secrets/requests",
    ),
  /** Writes the value to SecretStore, marks fulfilled; the value is never echoed back. */
  fulfillSecretRequest: (id: string, value: string) =>
    req<{ ok: true }>("POST", `/api/secrets/requests/${encodeURIComponent(id)}/fulfill`, { value }),
  cancelSecretRequest: (id: string) =>
    req<{ ok: true }>("POST", `/api/secrets/requests/${encodeURIComponent(id)}/cancel`, {}),

  // ---- Phase T4–T7: SSH connections ----
  listSshHosts: () => optionalReq<SshHostRecord[]>("GET", "/api/connections/ssh"),
  createSshHost: (b: SshHostInput) => req<SshHostRecord>("POST", "/api/connections/ssh", b),
  patchSshHost: (id: string, b: SshHostInput) =>
    req<SshHostRecord>("PATCH", `/api/connections/ssh/${encodeURIComponent(id)}`, b),
  deleteSshHost: (id: string) => req<void>("DELETE", `/api/connections/ssh/${encodeURIComponent(id)}`),
  /** `Host` blocks from ~/.ssh/config — names/hosts only, never key material. */
  listSshConfigAliases: () =>
    optionalReq<SshConfigAlias[]>("GET", "/api/connections/ssh/config-aliases"),
  /** Honest connectivity probe (`ssh -o BatchMode=yes … echo ok`). */
  testSshHost: (id: string) => req<SshTestResult>("POST", `/api/connections/ssh/${encodeURIComponent(id)}/test`, {}),

  // ---- Phase T4–T7: Tailscale ----
  getTailscaleStatus: () => optionalReq<TailscaleStatus>("GET", "/api/connections/tailscale/status"),
  /** Opt-in HTTPS MagicDNS proxy for the private tailnet (explicit confirm). */
  enableTailscaleServe: (port?: number, httpsPort?: number) =>
    req<TailscaleServeOutcome>("POST", "/api/connections/tailscale/serve", {
      ...(port !== undefined ? { port } : {}),
      ...(httpsPort !== undefined ? { httpsPort } : {}),
      confirm: true,
    }),
  /**
   * Disable serve. With `httpsPort`, removes ONLY that HTTPS port's mapping
   * (`--https=<port> off`), preserving unrelated routes like `/pvvault` :443.
   */
  disableTailscaleServe: (httpsPort?: number) =>
    req<TailscaleServeOutcome>("POST", "/api/connections/tailscale/serve/off", {
      ...(httpsPort !== undefined ? { httpsPort } : {}),
    }),

  // ---- Noodlecup Mobile v2 E2EE relay admin (desktop loopback) ----
  relayStatus: () => req<RelayStatusView>("GET", "/api/relay/status"),
  patchRelayConfig: (patch: RelayConfigPatchInput) =>
    req<RelayConfigView>("PATCH", "/api/relay/config", patch),
  createRelayPairing: (label?: string) =>
    req<RelayPairingView>("POST", "/api/relay/pair", label ? { label } : {}),
  relayDevices: () => req<RelayDeviceView[]>("GET", "/api/relay/devices"),
  revokeRelayDevice: (id: string) =>
    req<RelayRevokeOutcome>("DELETE", `/api/relay/devices/${encodeURIComponent(id)}`),

  // ---- Phase T4–T7: Read-only database registry ----
  listDbConnections: () => optionalReq<DbConnectionRecord[]>("GET", "/api/connections/databases"),
  createDbConnection: (b: DbConnectionInput) => req<DbConnectionRecord>("POST", "/api/connections/databases", b),
  patchDbConnection: (id: string, b: DbConnectionInput) =>
    req<DbConnectionRecord>("PATCH", `/api/connections/databases/${encodeURIComponent(id)}`, b),
  deleteDbConnection: (id: string) =>
    req<void>("DELETE", `/api/connections/databases/${encodeURIComponent(id)}`),
  /** Real probe; Postgres/MySQL report `driver_not_installed` honestly when the driver is missing. */
  testDbConnection: (id: string) =>
    req<DbTestResult>("POST", `/api/connections/databases/${encodeURIComponent(id)}/test`, {}),

  // ---- Priority dev tools: endpoint health monitors ----
  listHealthMonitors: () => optionalReq<HealthMonitorRecord[]>("GET", "/api/health-monitors"),
  createHealthMonitor: (b: CreateHealthMonitorInput) =>
    req<HealthMonitorRecord>("POST", "/api/health-monitors", b),
  patchHealthMonitor: (id: string, b: PatchHealthMonitorInput) =>
    req<HealthMonitorRecord>("PATCH", `/api/health-monitors/${encodeURIComponent(id)}`, b),
  deleteHealthMonitor: (id: string) =>
    req<void>("DELETE", `/api/health-monitors/${encodeURIComponent(id)}`),
  /** One immediate real check; the record's last_* fields update honestly. */
  checkHealthMonitorNow: (id: string) =>
    req<HealthMonitorRecord>("POST", `/api/health-monitors/${encodeURIComponent(id)}/check`, {}),

  // ---- Phase T4–T7: Managed local services ----
  listServices: () => optionalReq<ServiceInstanceRecord[]>("GET", "/api/services"),
  createService: (b: ServiceCreateInput) => req<ServiceInstanceRecord>("POST", "/api/services", b),
  deleteService: (id: string) => req<void>("DELETE", `/api/services/${encodeURIComponent(id)}`),
  startService: (id: string) => req<ServiceInstanceRecord>("POST", `/api/services/${encodeURIComponent(id)}/start`, {}),
  stopService: (id: string) => req<ServiceInstanceRecord>("POST", `/api/services/${encodeURIComponent(id)}/stop`, {}),
  restartService: (id: string) =>
    req<ServiceInstanceRecord>("POST", `/api/services/${encodeURIComponent(id)}/restart`, {}),
  /** Tail of the bounded ring buffer (GET → degrades to null when unsupported). */
  getServiceLogs: (id: string, lines = 100) =>
    optionalReq<ServiceLogsResult>("GET", `/api/services/${encodeURIComponent(id)}/logs?lines=${lines}`),

  // ---- Phase T4–T7: Scheduled tasks (automations) ----
  listSchedules: () => optionalReq<ScheduledTaskRecord[]>("GET", "/api/schedules"),
  createSchedule: (b: ScheduledTaskInput) => req<ScheduledTaskRecord>("POST", "/api/schedules", b),
  patchSchedule: (id: string, b: ScheduledTaskInput) =>
    req<ScheduledTaskRecord>("PATCH", `/api/schedules/${encodeURIComponent(id)}`, b),
  deleteSchedule: (id: string) => req<void>("DELETE", `/api/schedules/${encodeURIComponent(id)}`),
  runScheduleNow: (id: string) => req<{ ok: true }>("POST", `/api/schedules/${encodeURIComponent(id)}/run-now`, {}),

  // ---- Persistent Project Memory (Phase T3 blueprint §2.2) ----
  listMemories: (opts: { projectId?: string | null; q?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.q?.trim()) params.set("q", opts.q.trim());
    const qs = params.toString();
    return req<ProjectMemoryRecord[]>("GET", qs ? `/api/memories?${qs}` : "/api/memories");
  },
  createMemory: (b: CreateMemoryInput) => req<ProjectMemoryRecord>("POST", "/api/memories", b),
  deleteMemory: (id: string) => req<void>("DELETE", `/api/memories/${encodeURIComponent(id)}`),
  /** Server-backed saved prompts (falls back to local storage when unavailable). */
  listPrompts: () => optionalReq<PromptRecord[]>("GET", "/api/prompts"),
  createPrompt: (b: { title: string; content: string }) =>
    optionalReq<PromptRecord>("POST", "/api/prompts", b),
  updatePrompt: (id: string, b: { title?: string; content?: string }) =>
    optionalReq<PromptRecord>("PATCH", `/api/prompts/${encodeURIComponent(id)}`, b),
  deletePrompt: (id: string) => optionalReq<void>("DELETE", `/api/prompts/${encodeURIComponent(id)}`),

  /** Queued (not yet sent) messages for a thread while a turn is running. */
  listQueue: (threadId: string) =>
    optionalReq<QueuedMessageRecord[]>("GET", `/api/threads/${encodeURIComponent(threadId)}/queue`),
  enqueueMessage: (threadId: string, b: { text: string; afterSeq?: number }) =>
    optionalReq<QueuedMessageRecord>("POST", `/api/threads/${encodeURIComponent(threadId)}/queue`, b),
  dequeueMessage: (threadId: string, itemId: string) =>
    optionalReq<void>("DELETE", `/api/threads/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(itemId)}`),
  /** Retry the failed turn: replays everything up to `upToSeq` (defaults to the last user message). */
  retryThread: (threadId: string, upToSeq?: number) =>
    req<{ ok: true }>("POST", `/api/threads/${encodeURIComponent(threadId)}/messages/retry`, upToSeq !== undefined ? { upToSeq } : {}),

  /** Server-rendered thread export (Markdown or JSON); raw text, never JSON-parsed. */
  exportThread: (threadId: string, format: "md" | "json") =>
    optionalText(`/api/threads/${encodeURIComponent(threadId)}/export?format=${format}`),
  /** Parent breadcrumb + descendant subagent threads with honest event counts. */
  threadSubagents: (threadId: string) =>
    req<{
      parent: {
        id: string;
        parentThreadId: string | null;
        title: string;
        status: string;
        model: string | null;
        profileId: string;
        harnessId: string | null;
        updatedAt: number;
        eventCount: number;
        forkSourceJson: string | null;
        depth: number;
      } | null;
      subagents: Array<{
        id: string;
        parentThreadId: string | null;
        title: string;
        status: string;
        model: string | null;
        profileId: string;
        harnessId: string | null;
        updatedAt: number;
        eventCount: number;
        forkSourceJson: string | null;
        depth: number;
      }>;
    }>("GET", `/api/threads/${encodeURIComponent(threadId)}/subagents`),

  /** Old Session Importer: read-only scan of local Pi/OpenCode/Antigravity/BB/T3 Code sessions. */
  scanSessionImports: (source: "all" | SessionImportSource = "all", limit = 200) =>
    req<SessionScanResponse>("GET", `/api/sessions/import/scan?source=${encodeURIComponent(source)}&limit=${limit}`),
  /** Old Session Importer: read-only redacted metadata & snippet preview. */
  previewSessionImport: (source: SessionImportSource, id: string) =>
    req<SessionPreviewResponse>(
      "GET",
      `/api/sessions/import/preview?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`,
    ),
  /** Old Session Importer: idempotent import/fork of selected discovered sessions. */
  importSessions: (b: {
    items: SessionImportItem[];
    projectId?: string | null;
    profileId?: string | null;
    includeSubagents?: boolean;
    forkMode?: boolean;
  }) =>
    req<SessionImportResponse>("POST", "/api/sessions/import", b),

  /** Project file search (drives FilesTab and `@file` composer autocomplete). */
  projectFiles: async (projectId: string, q = "", limit = 100): Promise<Optional<ProjectFileEntry[]>> => {
    const res = await optionalReq<unknown>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/files?q=${encodeURIComponent(q)}&limit=${limit}`,
    );
    if (!res.ok) return res;
    return { ok: true, data: normalizeProjectFilesResponse(res.data) };
  },

  /** Project file graph (Vault Cluster Map / Graph RAG phase 1). */
  projectGraph: (projectId: string, opts: { maxFiles?: number; refresh?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.maxFiles !== undefined) params.set("maxFiles", String(opts.maxFiles));
    if (opts.refresh) params.set("refresh", "1");
    const qs = params.toString();
    return optionalReq<ProjectGraph>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/graph${qs ? `?${qs}` : ""}`,
    );
  },
  /** N-hop ego-graph neighborhood of one file (local-search seam). */
  projectGraphContext: (projectId: string, path: string, hops: number) =>
    optionalReq<ProjectGraphContext>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/graph/context?path=${encodeURIComponent(path)}&hops=${hops}`,
    ),

  // ---- Git write actions (Track A; hidden quietly until the server supports them) ----
  gitStage: (projectId: string, paths: string[]) =>
    req<{ ok: true; output?: string }>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/stage`, { paths }),
  gitUnstage: (projectId: string, paths: string[]) =>
    req<{ ok: true; output?: string }>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/unstage`, { paths }),
  gitCommit: (projectId: string, message: string) =>
    req<{ ok: true; output?: string; sha?: string }>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/commit`, { message }),
  /** Plain push — never `--force` (blueprint §4.5 hard rule). */
  gitPush: (projectId: string) =>
    req<{ ok: true; output?: string }>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/push`, {}),

  // ---- M0 read seams (optional badges/popovers; render nothing when absent) ----
  threadCheckpoints: (threadId: string) =>
    optionalReq<CheckpointRecord[]>("GET", `/api/threads/${encodeURIComponent(threadId)}/checkpoints`),
  restoreCheckpoint: (threadId: string, turn: string) =>
    req<{ ok: true }>("POST", `/api/threads/${encodeURIComponent(threadId)}/checkpoints/${encodeURIComponent(turn)}/restore`, {}),
  gitConflicts: (projectId: string) =>
    optionalReq<GitConflictRecord[]>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/conflicts`),
  tickets: (projectId?: string) =>
    optionalReq<TicketRecord[]>(
      "GET",
      projectId ? `/api/tickets?projectId=${encodeURIComponent(projectId)}` : "/api/tickets",
    ),

  // ---- Phase T9.1: Sandboxed HTML artifacts ----
  // `previewUrl`/image URLs are used directly as iframe/img `src` (never
  // fetched here); only the source text is read, for the copy action.
  /** HTML source of a stored artifact (optional: degrades when unsupported). */
  artifactSource: (artifactId: string) =>
    optionalText(`/api/artifacts/${encodeURIComponent(artifactId)}`),
  /** Same-origin preview URL served with a strict CSP (iframe `src`). */
  artifactPreviewUrl: (artifactId: string) => `/api/artifacts/${encodeURIComponent(artifactId)}`,
  /** Rendered PNG URL for the Download action. */
  artifactImageUrl: (artifactId: string) => `/api/artifacts/${encodeURIComponent(artifactId)}/image`,

  // ---- Phase T9.2: Self-hosted mesh (Headscale) + OAuth /mcp clients ----
  getMeshSettings: () => optionalReq<MeshSettings>("GET", "/api/mesh/settings"),
  /** `apiKey` in the body is write-only → SecretStore; never echoed back. */
  putMeshSettings: (b: MeshSettingsInput) => req<MeshSettings>("PUT", "/api/mesh/settings", b),
  getMeshStatus: () => optionalReq<MeshStatus>("GET", "/api/mesh/status"),
  listMeshNodes: () => optionalReq<MeshNode[]>("GET", "/api/mesh/nodes"),
  /** Mints a pre-auth key; the key value is returned ONCE (never re-fetched). */
  mintMeshPreauthKey: (b: { reusable?: boolean; expiresInHours?: number } = {}) =>
    req<MeshPreauthKeyResult>("POST", "/api/mesh/headscale/preauth-key", b),
  getMeshComposeTemplate: () =>
    optionalReq<string | { template?: string; yaml?: string; error?: string }>(
      "GET",
      "/api/mesh/headscale/compose-template",
    ),
  startMeshHeadscale: () => req<{ ok: true }>("POST", "/api/mesh/headscale/start", {}),
  stopMeshHeadscale: () => req<{ ok: true }>("POST", "/api/mesh/headscale/stop", {}),
  /** Registered OAuth 2.0 clients for the exposed /mcp (GET → degrades). */
  listMcpOauthClients: () => optionalReq<McpOauthClient[]>("GET", "/api/mcp/oauth/clients"),
  revokeMcpOauthClient: (id: string) =>
    req<{ ok: true }>("DELETE", `/api/mcp/oauth/clients/${encodeURIComponent(id)}`),

  // ---- Phase T9.3: PR Watch push wakeups ----
  listPrWatches: () => optionalReq<PrWatchRecord[]>("GET", "/api/pr-watches"),
  createPrWatch: (b: PrWatchInput) => req<PrWatchRecord>("POST", "/api/pr-watches", b),
  deletePrWatch: (id: string) => req<{ ok: true }>("DELETE", `/api/pr-watches/${encodeURIComponent(id)}`),
  checkPrWatchNow: (id: string) =>
    req<PrWatchRecord | { ok: true }>("POST", `/api/pr-watches/${encodeURIComponent(id)}/check-now`, {}),

  // ---- Phase T9.4: Plugins & Marketplace ----
  listPlugins: () => optionalReq<InstalledPluginRecord[]>("GET", "/api/plugins"),
  /** Stages an install — never auto-runs code (safe-by-default). */
  installPlugin: (b: PluginInstallInput) => req<InstalledPluginRecord>("POST", "/api/plugins/install", b),
  approvePlugin: (id: string) =>
    req<InstalledPluginRecord>("POST", `/api/plugins/${encodeURIComponent(id)}/approve`, {}),
  enablePlugin: (id: string) =>
    req<InstalledPluginRecord>("POST", `/api/plugins/${encodeURIComponent(id)}/enable`, {}),
  disablePlugin: (id: string) =>
    req<InstalledPluginRecord>("POST", `/api/plugins/${encodeURIComponent(id)}/disable`, {}),
  uninstallPlugin: (id: string) => req<{ ok: true }>("DELETE", `/api/plugins/${encodeURIComponent(id)}`),
  getPluginSkill: (id: string) =>
    optionalReq<PluginSkillResult>("GET", `/api/plugins/${encodeURIComponent(id)}/skill`),
  listPluginMarketplaces: () => optionalReq<PluginMarketplaceRecord[]>("GET", "/api/plugins/marketplaces"),
  addPluginMarketplace: (b: { name: string; sourceType: "local" | "git" | "index"; sourceRef: string }) =>
    req<PluginMarketplaceRecord>("POST", "/api/plugins/marketplaces", b),
  deletePluginMarketplace: (id: string) =>
    req<{ ok: true }>("DELETE", `/api/plugins/marketplaces/${encodeURIComponent(id)}`),
  /** Sync returns staged entries; installing stays a separate explicit action. */
  syncPluginMarketplace: (id: string) =>
    req<PluginMarketplaceEntry[]>("POST", `/api/plugins/marketplaces/${encodeURIComponent(id)}/sync`, {}),

  // ---- Phase T9.5: Per-thread MCP tool overrides ----
  listThreadMcpOverrides: (threadId: string) =>
    optionalReq<ThreadMcpOverrideRow[]>("GET", `/api/threads/${encodeURIComponent(threadId)}/mcp-overrides`),
  putThreadMcpOverride: (threadId: string, serverId: string, b: ThreadMcpOverrideInput) =>
    req<ThreadMcpOverrideRow>(
      "PUT",
      `/api/threads/${encodeURIComponent(threadId)}/mcp-overrides/${encodeURIComponent(serverId)}`,
      b,
    ),
  deleteThreadMcpOverride: (threadId: string, serverId: string) =>
    req<{ ok: true }>(
      "DELETE",
      `/api/threads/${encodeURIComponent(threadId)}/mcp-overrides/${encodeURIComponent(serverId)}`,
    ),

  // ---- Developers D1: IDE connect (thread worktree + file:line) ----
  /** Open the thread's active worktree/project (optionally at path:line:col). */
  openThreadIn: (
    threadId: string,
    b: { app: OpenInAppInput["app"]; path?: string; line?: number; column?: number },
  ) => req<{ ok: true }>("POST", `/api/threads/${encodeURIComponent(threadId)}/open-in`, b),
  /** Project-root open-in extended with optional path/line/column. */
  openProjectInPath: (
    projectId: string,
    b: { app: OpenInAppInput["app"]; path?: string; line?: number; column?: number },
  ) => req<{ ok: true }>("POST", `/api/projects/${encodeURIComponent(projectId)}/open-in`, b),

  // ---- Developers D2: File read seam + dev scripts + port killer ----
  /**
   * Read one project file (text-only, bounded, traversal-safe). Secret files
   * (`.env*`, keys, certs) answer 403 — callers render a calm banner. GET
   * reads degrade via `optionalReq`.
   */
  projectFile: async (projectId: string, path: string): Promise<Optional<ProjectFileContent>> => {
    try {
      return {
        ok: true,
        data: await req<ProjectFileContent>(
          "GET",
          `/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(path)}`,
        ),
      };
    } catch (e: unknown) {
      // Only a genuinely absent route / 501 / network failure degrades; real
      // 404s (`file not found`, `project not found`) must surface honestly.
      if (e instanceof ApiError) {
        if (isMissingRouteFailure(e.status, e.json)) return { ok: false, data: null };
        throw e;
      }
      if (e instanceof TypeError) return { ok: false, data: null };
      throw e;
    }
  },
  projectFilesExist: async (projectId: string, paths: readonly string[]): Promise<Record<string, boolean>> => {
    try {
      const res = await req<{ exists?: Record<string, boolean> }>(
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/files/exists`,
        { paths },
      );
      return res?.exists && typeof res.exists === "object" ? res.exists : {};
    } catch {
      return {};
    }
  },
  listDevScripts: (projectId: string) =>
    optionalReq<ProjectDevScript[]>("GET", `/api/projects/${encodeURIComponent(projectId)}/dev-scripts`),
  /** Explicit loopback port kill (server validates PID ownership + audits). */
  killPort: (port: number) =>
    req<{ ok: true }>("POST", "/api/services/kill-port", { port, confirm: true }),
  /** Read-only live listening TCP ports with owning process + matched service. */
  listPorts: () => optionalReq<ListeningPortsResult>("GET", "/api/ports"),

  // ---- Developers D4: Docker Compose & Kubernetes (read-mostly) ----
  listDockerCompose: () =>
    optionalReq<DockerComposeStatusResult>("GET", "/api/infra/docker-compose"),
  listK8s: () => optionalReq<K8sStatusResult>("GET", "/api/infra/k8s"),
  getK8sLogs: (pod: string, namespace?: string | null, lines = 200) => {
    const params = new URLSearchParams({ name: pod, lines: String(lines) });
    if (namespace) params.set("namespace", namespace);
    return optionalReq<K8sLogsResult>("GET", `/api/infra/k8s/logs?${params.toString()}`);
  },

  // ---- Developers D3: API request collections (Postman-lite) ----
  listApiCollections: (projectId?: string | null) =>
    optionalReq<ApiCollectionRecord[]>(
      "GET",
      projectId ? `/api/api-collections?projectId=${encodeURIComponent(projectId)}` : "/api/api-collections",
    ),
  createApiCollection: (b: { name: string; projectId?: string | null }) =>
    req<ApiCollectionRecord>("POST", "/api/api-collections", b),
  deleteApiCollection: (id: string) =>
    req<{ ok: true }>("DELETE", `/api/api-collections/${encodeURIComponent(id)}`),
  listApiRequests: (collectionId?: string | null) =>
    optionalReq<ApiRequestRecord[]>(
      "GET",
      collectionId ? `/api/api-requests?collectionId=${encodeURIComponent(collectionId)}` : "/api/api-requests",
    ),
  createApiRequest: (b: ApiRequestInput) => req<ApiRequestRecord>("POST", "/api/api-requests", b),
  patchApiRequest: (id: string, b: ApiRequestInput) =>
    req<ApiRequestRecord>("PATCH", `/api/api-requests/${encodeURIComponent(id)}`, b),
  deleteApiRequest: (id: string) => req<{ ok: true }>("DELETE", `/api/api-requests/${encodeURIComponent(id)}`),
  /** Runs a saved request (SSRF/allowlist + SecretStore ref injection). */
  runApiRequest: (id: string) =>
    req<ApiRequestRunResult>("POST", `/api/api-requests/${encodeURIComponent(id)}/run`, {}),

  // ---- Developers D5: Test run history & re-runs ----
  listTestRuns: (opts: { projectId?: string | null; kind?: TestRunKind; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.kind) params.set("kind", opts.kind);
    if (opts.limit) params.set("limit", String(opts.limit));
    const qs = params.toString();
    return optionalReq<TestRunRecord[]>("GET", qs ? `/api/test-runs?${qs}` : "/api/test-runs");
  },
  /** Re-run endpoint degrades to a calm notice while unavailable. */
  runTestRun: (b: TestRunInput) =>
    optionalReq<TestRunRecord>("POST", "/api/test-runs/run", b),
  /** Bounded HTTP benchmark against a loopback/allowlisted URL (honest stats). */
  runPerfSmoke: (b: PerfSmokeInput) =>
    req<TestRunWithResult>("POST", "/api/test-runs/perf-smoke", b),
  /** Real raw + gzip bytes of a project-contained dist dir (deltas vs baseline). */
  checkBundleSize: (b: BundleSizeInput) =>
    req<TestRunWithResult>("POST", "/api/test-runs/bundle-size", b),

  // ---- Read-only DB explorer (DbTab) ----
  listDbTables: (id: string) =>
    optionalReq<DbTableSummary[]>("GET", `/api/connections/databases/${encodeURIComponent(id)}/tables`),
  /** Read-only query (SELECT-only enforced server-side; capped rows). */
  queryDbConnection: (id: string, sql: string) =>
    optionalReq<DbQueryResult>("POST", `/api/connections/databases/${encodeURIComponent(id)}/query`, { sql }),

  // ---- Benchmarks (docs/benchmark-module-blueprint.md §3.4) ----
  benchmarks: (opts: { refresh?: boolean; source?: BenchmarkSourceQueryValue } = {}) => {
    const params = new URLSearchParams();
    if (opts.refresh) params.set("refresh", "1");
    if (opts.source && opts.source !== "all") params.set("source", opts.source);
    const qs = params.toString();
    return req<BenchmarkResponse>("GET", qs ? `/api/benchmarks/models?${qs}` : "/api/benchmarks/models");
  },
  benchmarkStatus: () => req<{ sources: BenchmarkSourceStatus[] }>("GET", "/api/benchmarks/status"),
  /** Write-only: stored strictly in the server SecretStore; never echoed back. */
  setArtificialAnalysisKey: (apiKey: string) =>
    req<{ ok: true; keyConfigured: boolean }>("POST", "/api/benchmarks/artificial-analysis-key", { apiKey }),
  clearArtificialAnalysisKey: () =>
    req<{ ok: true; keyConfigured: boolean }>("DELETE", "/api/benchmarks/artificial-analysis-key"),
  localBenchmarks: (
    opts: {
      refresh?: boolean;
      tzOffsetMin?: number;
      source?: LocalBenchmarkSourceId | "all";
      model?: string;
      sinceDays?: number | null;
    } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.refresh) params.set("refresh", "1");
    if (typeof opts.tzOffsetMin === "number" && Number.isFinite(opts.tzOffsetMin)) {
      params.set("tzOffsetMin", String(Math.trunc(opts.tzOffsetMin)));
    }
    if (opts.source && opts.source !== "all") params.set("source", opts.source);
    if (opts.model && opts.model.trim()) params.set("model", opts.model.trim());
    if (typeof opts.sinceDays === "number" && opts.sinceDays > 0) {
      params.set("sinceDays", String(Math.trunc(opts.sinceDays)));
    }
    const qs = params.toString();
    return req<LocalBenchmarkResponse>("GET", qs ? `/api/benchmarks/local?${qs}` : "/api/benchmarks/local");
  },
  localBenchmarkSources: (refresh = false) =>
    req<{ sources: LocalBenchmarkSourceInfo[] }>(
      "GET",
      refresh ? "/api/benchmarks/local/sources?refresh=1" : "/api/benchmarks/local/sources",
    ),

  // ---- Thread task-completion ratings (docs/thread-rating-feedback-loop-blueprint.md §5) ----
  threadRatings: (threadId: string) =>
    req<{ ratings: ModelRatingRecord[] }>("GET", `/api/threads/${encodeURIComponent(threadId)}/ratings`),
  upsertThreadRating: (threadId: string, body: UpsertModelRatingInput) =>
    req<{ rating: ModelRatingRecord }>("PUT", `/api/threads/${encodeURIComponent(threadId)}/ratings`, body),
  deleteThreadRating: (threadId: string, ratingId: string) =>
    req<void>("DELETE", `/api/threads/${encodeURIComponent(threadId)}/ratings/${encodeURIComponent(ratingId)}`),
  benchmarkRatings: (opts: { harness?: string; model?: string; taskKind?: RatingTaskKind } = {}) => {
    const params = new URLSearchParams();
    if (opts.harness?.trim()) params.set("harness", opts.harness.trim());
    if (opts.model?.trim()) params.set("model", opts.model.trim());
    if (opts.taskKind) params.set("taskKind", opts.taskKind);
    const qs = params.toString();
    return req<ModelRatingsResponse>("GET", qs ? `/api/benchmarks/ratings?${qs}` : "/api/benchmarks/ratings");
  },

  // ---- Developers D7: Background processes, tmux sessions & memory ----
  listProcesses: () => optionalReq<ProcessListResult>("GET", "/api/processes"),
  getProcessOutput: (id: string, lines = 200) =>
    optionalReq<ProcessOutputResult>(
      "GET",
      `/api/processes/${encodeURIComponent(id)}/output?lines=${lines}`,
    ),
  /** Clean stop (SIGTERM → timeout → SIGKILL / tmux kill-session), audited. */
  killProcess: (id: string) =>
    req<{ ok: true }>("POST", `/api/processes/${encodeURIComponent(id)}/kill`, { confirm: true }),
};

// ---- Track A response record shapes (mirrors the server contract §3) ----

export interface ThreadAttachmentRecord {
  id: string;
  threadId: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

export interface SkillSummary {
  id: string;
  name: string;
  description?: string;
  prompt?: string;
}

export interface PromptRecord {
  id: string;
  title: string;
  content: string;
  createdAt?: number;
}

export interface QueuedMessageRecord {
  id: string;
  text: string;
  position?: number;
  createdAt?: number;
}

import { isMissingRouteFailure } from "./lib/apiErrors.js";
import { normalizeProjectFilesResponse, type ProjectFileEntry } from "./lib/projectFiles.js";
export type { ProjectFileEntry };

export interface CheckpointRecord {
  turn: string;
  seq: number;
  title?: string;
  createdAt: number;
}

export interface GitConflictRecord {
  path: string;
  branches: string[];
}

export interface TicketRecord {
  id: string;
  title: string;
  status?: string;
  projectId?: string | null;
}

// ---- Brainstorm wire contract (frozen, mirrors @noodlecup/domain §3) ----
// Local client types (never raw Excalidraw JSON leaves the app — compilation
// to ASCII / Mermaid / Semantic IR happens server-side).

export type BrainstormNodeKind = "box" | "container" | "decision" | "process" | "endpoint" | "note";
export type BrainstormDecisionStatus = "open" | "accepted" | "rejected";
export type BrainstormTaskStatus = "draft" | "scheduled" | "done";
export type BrainstormCompileFormat = "ascii" | "mermaid" | "semantic";
export type BrainstormTemplateId = "blank" | "ui_shell" | "flowchart" | "sequence";

export interface BrainstormBoardRecord {
  id: string;
  projectId: string | null;
  threadId: string | null;
  title: string;
  /** Excalidraw scene JSON string — rendered in the canvas, never sent to LLMs. */
  sceneJson: string;
  /** Compiled BrainstormSceneGraph JSON string (server-maintained cache). */
  semanticJson: string;
  /** Precompiled Box-Drawing ASCII wireframe (server-maintained cache). */
  asciiCache: string;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface BrainstormBoardSummary {
  id: string;
  projectId: string | null;
  threadId: string | null;
  title: string;
  nodeCount: number;
  edgeCount: number;
  decisionCount: number;
  taskCount: number;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface BrainstormDecisionRecord {
  id: string;
  boardId: string;
  nodeId: string | null;
  title: string;
  status: BrainstormDecisionStatus;
  rationale: string;
  createdAt: number;
  updatedAt: number;
}

export interface BrainstormTaskRecord {
  id: string;
  boardId: string;
  title: string;
  description: string;
  dependsOn: string[];
  taskKind: string;
  estTokensP50: number | null;
  estTokensP90: number | null;
  actualTokens: number | null;
  calendarEventId: string | null;
  status: BrainstormTaskStatus;
  createdAt: number;
  updatedAt: number;
}

export interface BrainstormBoardsResponse {
  boards: BrainstormBoardSummary[];
}

export interface BrainstormBoardDetail {
  board: BrainstormBoardRecord;
  decisions: BrainstormDecisionRecord[];
  tasks: BrainstormTaskRecord[];
}

export interface BrainstormCompiledView {
  boardId: string;
  version: number;
  format: BrainstormCompileFormat;
  content: string;
  /** Honest `~` estimate (estimated: true) — never presented as exact. */
  approxTokens: number;
  estimated: true;
}

/** WS `brainstorm_updated` payload broadcast on every board/decision/task mutation. */
export interface BrainstormUpdateEvent {
  boardId: string;
  threadId: string | null;
  projectId: string | null;
  version: number;
  updatedAt: number;
}

export interface BrainstormCreateInput {
  title: string;
  projectId?: string | null;
  threadId?: string | null;
  templateId?: BrainstormTemplateId;
  sceneJson?: string;
}

export interface BrainstormPatchInput {
  title?: string;
  projectId?: string | null;
  threadId?: string | null;
  sceneJson?: string;
  /** Optimistic concurrency: `409 Conflict` when stale (clean reload prompt, never clobber). */
  expectedVersion?: number;
}

export interface BrainstormDecisionInput {
  title?: string;
  status?: BrainstormDecisionStatus;
  rationale?: string;
  nodeId?: string | null;
}

export interface BrainstormTaskInput {
  title?: string;
  description?: string;
  dependsOn?: string[];
  taskKind?: string;
  estTokensP50?: number | null;
  estTokensP90?: number | null;
  actualTokens?: number | null;
  status?: BrainstormTaskStatus;
}

/** Server → client messages streamed on `/ws` for a subscribed browser session. */
export type BrowserWsMessage =
  | { type: "browser_state"; session: string; state: BrowserSessionState }
  | {
      type: "browser_frame";
      session: string;
      seq: number;
      mimeType: string;
      data: string;
      /** Source viewport pixels when the server could decode them. */
      width?: number;
      height?: number;
    }
  | { type: "browser_takeover"; session: string; paused: boolean; request?: BrowserTakeoverEvent }
  | { type: "browser_error"; session: string; error: string };

export interface ParsedQuotaWindow {
  id: string;
  label?: string;
  window?: string;
  group?: string;
  usedPct: number;
  resetsAt?: string;
  summary?: string;
}

export interface ParsedQuota {
  usedPct: number;
  resetsAt?: string;
  summary?: string;
  windows?: ParsedQuotaWindow[];
}

export function parseQuota(p: ProfileRecord): ParsedQuota | null {
  if (!p.quotaSnapshotJson) return null;
  try {
    const q = JSON.parse(p.quotaSnapshotJson) as {
      usedPct?: unknown;
      resetsAt?: unknown;
      summary?: unknown;
      windows?: unknown;
    };
    if (typeof q.usedPct !== "number" || !Number.isFinite(q.usedPct)) return null;
    const windows = Array.isArray(q.windows)
      ? q.windows
          .filter(
            (w): w is Record<string, unknown> =>
              Boolean(w) &&
              typeof w === "object" &&
              typeof (w as Record<string, unknown>).id === "string" &&
              typeof (w as Record<string, unknown>).usedPct === "number" &&
              Number.isFinite((w as Record<string, unknown>).usedPct),
          )
          .map((w) => ({
            id: String(w.id),
            ...(typeof w.label === "string" && w.label ? { label: w.label } : {}),
            ...(typeof w.window === "string" && w.window ? { window: w.window } : {}),
            ...(typeof w.group === "string" && w.group ? { group: w.group } : {}),
            usedPct: w.usedPct as number,
            ...(typeof w.resetsAt === "string" && w.resetsAt ? { resetsAt: w.resetsAt } : {}),
            ...(typeof w.summary === "string" && w.summary ? { summary: w.summary } : {}),
          }))
      : undefined;
    return {
      usedPct: q.usedPct,
      ...(typeof q.resetsAt === "string" && q.resetsAt ? { resetsAt: q.resetsAt } : {}),
      ...(typeof q.summary === "string" && q.summary ? { summary: q.summary } : {}),
      ...(windows && windows.length > 0 ? { windows } : {}),
    };
  } catch { return null; }
}

export function wsUrl(): string {
  return buildWsUrlForBase(null);
}

/**
 * Resolve the WebSocket URL for connecting to `/ws`.
 * On web / PWA / Electron this returns the same-origin `wsUrl()` with zero
 * extra network requests. On Capacitor native it exchanges the Bearer token
 * for a single-use 30s ticket via `POST /api/mobile/ws-ticket`.
 */
export async function resolveAuthenticatedWsUrl(): Promise<string> {
  if (!isCapacitorNative()) {
    return wsUrl();
  }
  const serverUrl = getNativeServerUrl();
  if (!serverUrl) {
    throw new Error("No host server URL configured.");
  }
  const path = "/api/mobile/ws-ticket";
  const res = await fetch(resolveApiUrl(path), {
    method: "POST",
    credentials: "same-origin",
    headers: {
      ...getNativeAuthHeaders(),
      "content-type": "application/json",
    },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
    maybeNotifyUnauthorized(res.status, path);
    throw new ApiError(res.status, `POST ${path}`, text, json);
  }
  const data = (await res.json()) as { ticket?: string };
  if (!data?.ticket) {
    throw new Error("Server did not return a WebSocket ticket.");
  }
  return buildWsUrlForBase(serverUrl, data.ticket);
}
