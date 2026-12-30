/**
 * Self-contained TypeScript mirror of the Phase T9 backend API contracts
 * (`docs/phase-t9-backend-full-plan.md` §2–§4).
 *
 * WHY THIS FILE EXISTS (plan §1 rule 6): the backend work lands in a parallel
 * worktree, so `packages/domain` does NOT yet carry these schemas. Mirroring
 * them here keeps the console compiling cleanly against the CURRENT domain
 * package. When the backend merges, these types converge with the domain
 * schemas (same field names, same honesty rules).
 *
 * Honesty rules baked into every shape:
 * - Secret VALUES never appear in any record — only key names, `secretRef`
 *   strings, booleans (`tokenConfigured`), or one-time values that are shown
 *   exactly once and never re-fetched.
 * - Missing capabilities are explicit (`installed: false`, `available: false`,
 *   `driver_not_installed`, `skipped`), never fabricated.
 * - Nullable numbers stay nullable (`null` = the server could not report).
 */

// ---------------------------------------------------------------------------
// T9.1 — Sandboxed HTML artifacts (`html_preview` / `html_render` MCP tools)
// ---------------------------------------------------------------------------

/** `thread_event` payload emitted when an HTML artifact is stored. */
export interface HtmlArtifactEvent {
  type: "html_artifact";
  artifactId: string;
  title: string;
  /** Same-origin URL served with a strict CSP (`GET /api/artifacts/:id`). */
  previewUrl: string;
  /** Preferred iframe height; `null`/absent = the card picks a default. */
  heightPx?: number | null;
}

/** Read-only file content for the Quick Code Viewer (`GET /api/projects/:id/file`). */
export interface ProjectFileContent {
  path: string;
  content: string;
  sizeBytes: number;
  /** True when the server capped the payload (<= 512 KB contract). */
  truncated?: boolean;
}

// ---------------------------------------------------------------------------
// T9.2 — Self-hosted mesh (Headscale) + OAuth 2.0 for the exposed /mcp
// ---------------------------------------------------------------------------

export type MeshMode = "local_only" | "tailscale_saas" | "headscale_self_hosted";
export type MeshHeadscaleSubmode = "managed" | "external";

export interface MeshSettings {
  id: string;
  mode: MeshMode;
  headscaleSubmode: MeshHeadscaleSubmode;
  loginServerUrl: string | null;
  baseDomain: string | null;
  embeddedDerpEnabled: boolean;
  derpPort: number;
  /** Opt-in: expose `/mcp` on the mesh (OAuth-protected). */
  exposeMcp: boolean;
  updatedAt: number;
}

/** PUT body for `/api/mesh/settings`. `apiKey` is write-only → SecretStore. */
export interface MeshSettingsInput {
  mode?: MeshMode;
  headscaleSubmode?: MeshHeadscaleSubmode;
  loginServerUrl?: string | null;
  baseDomain?: string | null;
  embeddedDerpEnabled?: boolean;
  derpPort?: number;
  exposeMcp?: boolean;
  /** Write-only Headscale API key (external submode) → `mesh:headscale:api_key`. */
  apiKey?: string;
}

/** Honest `GET /api/mesh/status` — every unknown field is `null`/absent. */
export interface MeshStatus {
  installed: boolean;
  running: boolean;
  mode: MeshMode;
  submode?: MeshHeadscaleSubmode | null;
  version?: string | null;
  tailscaleInstalled?: boolean;
  nodeCount?: number | null;
  exposeMcp?: boolean;
  error?: string | null;
}

export interface MeshNode {
  id: string;
  name: string;
  dnsName: string | null;
  ips: string[];
  userLabel?: string | null;
  online: boolean;
  lastSeenAt: number | null;
  syncedAt?: number | null;
}

/**
 * Pre-auth key result — `key` is returned ONCE (never stored plaintext, never
 * logged). `qrPayload` is the string to encode for mobile pairing.
 */
export interface MeshPreauthKeyResult {
  ok: true;
  key: string;
  reusable: boolean;
  expiresAt: number | null;
  loginServerUrl: string | null;
  /** Ready-to-copy `tailscale up --login-server <url> --authkey <key>`. */
  tailscaleUpCommand: string;
  qrPayload: string;
}

/** `GET /api/mcp/oauth/clients` — registered OAuth 2.0 clients for /mcp. */
export interface McpOauthClient {
  id: string;
  name: string;
  redirectUris: string[];
  scopes: string[];
  createdAt: number;
  revokedAt: number | null;
  /** Count of non-revoked tokens (access + refresh); absent when unreported. */
  tokenCount?: number | null;
}

// ---------------------------------------------------------------------------
// T9.3 — PR Watch push wakeups
// ---------------------------------------------------------------------------

export type PrWatchUntilState = "checks" | "merged";
export type PrWatchStatus = "watching" | "completed" | "paused";

export interface PrWatchRecord {
  id: string;
  actorId?: string;
  threadId: string | null;
  projectId: string | null;
  /** `owner/repo` slug as reported by `gh`. */
  repository: string;
  prNumber: number;
  url: string | null;
  untilState: PrWatchUntilState;
  status: PrWatchStatus;
  /** `gh pr view` checks rollup, honest strings (`pass`/`fail`/`pending`/null). */
  lastChecksState: string | null;
  lastReviewCount: number | null;
  lastCommentCount: number | null;
  /** `null` = not reported; `false` = merge conflicts. */
  lastMergeable: boolean | null;
  /** Raw PR state (`OPEN`/`MERGED`/`CLOSEED`/null). */
  lastPrState: string | null;
  lastCheckedAt: number | null;
  pollIntervalMs: number | null;
  createdAt: number;
  updatedAt: number;
}

/** POST body for `/api/pr-watches`. */
export interface PrWatchInput {
  projectId?: string | null;
  threadId?: string | null;
  repository: string;
  prNumber: number;
  url?: string | null;
  untilState?: PrWatchUntilState;
}

// ---------------------------------------------------------------------------
// T9.4 — Plugin SDK & Marketplace (safe-by-default)
// ---------------------------------------------------------------------------

export type PluginTrustLevel = "declarative" | "code";

/** Explicit permission allowlist from `@noodlecup/plugin-sdk`. */
export type PluginPermission =
  | "ui:module"
  | "ui:panel"
  | "mcp:register"
  | "skill:provide"
  | "api:routes"
  | "fs:project";

export interface InstalledPluginRecord {
  id: string;
  name: string;
  version: string;
  sourceType: "local" | "git" | "marketplace";
  sourceRef: string;
  installPath: string | null;
  trustLevel: PluginTrustLevel;
  /** Raw permission strings — unknown ones render as honest neutral chips. */
  permissions: string[];
  enabled: boolean;
  /** `code` plugins stay blocked until this is true (explicit approval). */
  approved: boolean;
  installedAt: number;
  updatedAt: number;
}

/** POST body for `/api/plugins/install` — stages, never auto-runs code. */
export interface PluginInstallInput {
  sourceType: "local" | "git" | "marketplace";
  /** Local path, Git URL, or marketplace entry reference. */
  sourceRef: string;
  name?: string;
}

export type PluginMarketplaceSourceType = "local" | "git" | "index";

export interface PluginMarketplaceRecord {
  id: string;
  name: string;
  /** HTTPS JSON index URL (sourceType `index`); null for local/git sources. */
  indexUrl: string | null;
  sourceType: PluginMarketplaceSourceType;
  sourceRef: string;
  enabled: boolean;
  lastSyncedAt: number | null;
  createdAt: number;
}

/** One staged entry discovered by a marketplace sync (never auto-installed). */
export interface PluginMarketplaceEntry {
  id: string;
  marketplaceId: string;
  name: string;
  version: string | null;
  description: string | null;
  trustLevel: PluginTrustLevel;
  permissions: string[];
  sourceType: "local" | "git" | "marketplace";
  sourceRef: string;
  installed: boolean;
}

/** GET `/api/plugins/:id/skill` — the bundled SKILL.md, rendered read-only. */
export interface PluginSkillResult {
  id: string;
  name: string;
  skillMarkdown: string;
}

// ---------------------------------------------------------------------------
// T9.5 — Per-thread MCP tool overrides
// ---------------------------------------------------------------------------

export interface ThreadMcpOverrideRow {
  threadId: string;
  serverId: string;
  /** Denormalized server name when the server can provide it (nullable). */
  serverName?: string | null;
  /** `null` = inherit, `true` = forced on, `false` = forced off. */
  enabled: boolean | null;
  /** `null` = no allowlist (allow-all minus denies); array = explicit allowlist. */
  allowedTools: string[] | null;
  deniedTools: string[];
  updatedAt: number;
}

/** PUT body for `/api/threads/:id/mcp-overrides/:serverId`. */
export interface ThreadMcpOverrideInput {
  enabled?: boolean | null;
  allowedTools?: string[] | null;
  deniedTools?: string[];
}

// ---------------------------------------------------------------------------
// Developers Phase — D3 API request collections (Postman-lite)
// ---------------------------------------------------------------------------

export type ApiRequestMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * One saved header: key NAME plus an optional SecretStore reference. Raw
 * secret values are never stored or echoed — the server injects the value at
 * run time from `secretRef`.
 */
export interface ApiRequestHeader {
  name: string;
  secretRef?: string | null;
}

export interface ApiCollectionRecord {
  id: string;
  projectId: string | null;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface ApiRequestRecord {
  id: string;
  projectId: string | null;
  collectionId: string | null;
  name: string;
  method: ApiRequestMethod;
  url: string;
  headers: ApiRequestHeader[];
  body: string | null;
  lastStatus: number | null;
  lastLatencyMs: number | null;
  createdAt: number;
  updatedAt: number;
}

/** Body for create/patch; `collectionId` links a request to a collection. */
export interface ApiRequestInput {
  name?: string;
  collectionId?: string | null;
  method?: ApiRequestMethod;
  url?: string;
  headers?: ApiRequestHeader[];
  body?: string | null;
}

/** Result of `POST /api/api-requests/:id/run` (SSRF/allowlist enforced). */
export interface ApiRequestRunResult {
  ok: boolean;
  status: number | null;
  statusText?: string | null;
  latencyMs: number | null;
  contentType?: string | null;
  /** Bounded response preview; secrets are never echoed back. */
  bodyText?: string | null;
  truncated?: boolean;
  error?: string | null;
}

// ---------------------------------------------------------------------------
// Developers Phase — D5 test runs & perf history
// ---------------------------------------------------------------------------

export type TestRunKind =
  | "preview_verify"
  | "a11y"
  | "playwright"
  | "checks"
  | "deploy_smoke"
  | "perf";

export type TestRunStatus = "passed" | "failed" | "skipped";

export interface TestRunRecord {
  id: string;
  projectId: string | null;
  threadId: string | null;
  kind: TestRunKind;
  status: TestRunStatus;
  /** JSON summary blob — shape varies by kind; parsed defensively. */
  summaryJson: string | null;
  artifactIds: string[];
  durationMs: number | null;
  createdAt: number;
}

/** Web Vitals subset for `kind: "perf"` runs — every field honestly nullable. */
export interface WebVitalsSummary {
  ttfbMs?: number | null;
  domContentLoadedMs?: number | null;
  loadMs?: number | null;
  lcpMs?: number | null;
  cls?: number | null;
  resourceCount?: number | null;
  transferBytes?: number | null;
}

/** POST body for `/api/test-runs/run`. */
export interface TestRunInput {
  projectId?: string | null;
  threadId?: string | null;
  kind?: TestRunKind;
}

// ---------------------------------------------------------------------------
// Developers Phase — D2 dev-script detection
// ---------------------------------------------------------------------------

export type DevScriptSource = "package.json" | "Makefile" | "docker-compose";

/** One detected (never executed) dev script, read-only. */
export interface ProjectDevScript {
  name: string;
  command: string;
  args: string[];
  source: DevScriptSource;
  description?: string | null;
}

// ---------------------------------------------------------------------------
// Developers Phase — D4 Docker Compose & Kubernetes (read-mostly)
// ---------------------------------------------------------------------------

export interface InfraContainerStatus {
  id: string;
  name: string;
  image: string | null;
  state: string | null;
  status: string | null;
  ports: string[];
  service?: string | null;
}

/** `GET /api/infra/docker-compose` — honest `available: false` without Docker. */
export interface DockerComposeStatusResult {
  available: boolean;
  error?: string | null;
  containers: InfraContainerStatus[];
}

export interface K8sPodSummary {
  name: string;
  namespace: string | null;
  status: string | null;
  /** Readiness string as reported (`2/2`), null when unknown. */
  ready: string | null;
  restarts: number | null;
  ageSeconds: number | null;
}

/** `GET /api/infra/k8s` — honest `available: false` without kubectl/cluster. */
export interface K8sStatusResult {
  available: boolean;
  error?: string | null;
  pods: K8sPodSummary[];
}

/** `GET /api/infra/k8s/logs` — bounded pod log tail. */
export interface K8sLogsResult {
  available: boolean;
  error?: string | null;
  lines: string[];
}

// ---------------------------------------------------------------------------
// Read-only DB explorer (DbTab) — SELECT-only, capped rows
// ---------------------------------------------------------------------------

export interface DbTableSummary {
  schema: string | null;
  name: string;
  rowCount: number | null;
}

/** Result of `POST /api/connections/databases/:id/query` (read-only). */
export interface DbQueryResult {
  ok: boolean;
  columns: string[];
  rows: unknown[][];
  /** True when the server capped rows (100-row contract). */
  truncated: boolean;
  rowCount?: number;
  error?: string | null;
  driverNotInstalled?: boolean;
  engine?: string;
}

// ---------------------------------------------------------------------------
// Developers Phase — D7 background processes, tmux sessions & memory monitor
// ---------------------------------------------------------------------------

export type ProcessKind = "service" | "terminal" | "tmux";
export type ProcessBackend = "pty" | "tmux";

export interface ProcessRecord {
  id: string;
  kind: ProcessKind;
  label: string;
  backend: ProcessBackend;
  /** Null when the PID tree is unavailable — never fabricated. */
  pid: number | null;
  childCount: number | null;
  rssBytes: number | null;
  cpuPct: number | null;
  startedAt: number | null;
  /** `tmux -L noodlecup attach -t <name>` when backend === "tmux". */
  attachCommand: string | null;
  status: string;
}

/** Aggregated system summary from the server-side process monitor. */
export interface ProcessSummary {
  activeCount: number;
  totalRssBytes: number | null;
  hostTotalMemBytes: number | null;
  hostFreeMemBytes: number | null;
  tmuxAvailable: boolean;
}

/** `GET /api/processes` — unified list + summary. */
export interface ProcessListResult {
  summary: ProcessSummary | null;
  processes: ProcessRecord[];
}

/** `GET /api/processes/:id/output?lines=N` — recent scrollback / capture-pane. */
export interface ProcessOutputResult {
  lines: string[];
  error?: string | null;
}
// ---------------------------------------------------------------------------
// Priority dev tools — perf smoke & bundle size (priority-dev-tools blueprint)
// ---------------------------------------------------------------------------

/** Result of `POST /api/test-runs/perf-smoke` — every stat is a real measurement. */
export interface PerfSmokeResult {
  url: string;
  method: string;
  requested: number;
  completed: number;
  failed: number;
  errorRate: number;
  minMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  avgMs: number | null;
  statusCounts: Record<string, number>;
  latenciesMs: number[];
  errors: string[];
  durationMs: number;
}

export interface BundleExtensionBucket {
  extension: string;
  files: number;
  bytes: number;
  gzipBytes: number;
}

export interface BundleSizeDelta {
  extension: string;
  previousBytes: number | null;
  currentBytes: number;
  deltaBytes: number | null;
  deltaPct: number | null;
}

/** Result of `POST /api/test-runs/bundle-size` — real raw + gzip level-6 bytes. */
export interface BundleSizeResult {
  dir: string;
  fileCount: number;
  totalBytes: number;
  totalGzipBytes: number;
  byExtension: BundleExtensionBucket[];
  truncated: boolean;
  gzipSkippedCount: number;
  measuredAt: number;
  baseline: { path: string; measuredAt: number } | null;
  deltas: BundleSizeDelta[];
  totalDelta: BundleSizeDelta | null;
}

/** Wrapper responses (run record + result) used by both new endpoints. */
export interface TestRunWithResult {
  run: TestRunRecord;
  result: PerfSmokeResult | BundleSizeResult;
}

export interface PerfSmokeInput {
  url: string;
  requests?: number;
  concurrency?: number;
  timeoutMs?: number;
  method?: "GET" | "HEAD";
  allowedOrigins?: string[];
  projectId?: string | null;
  threadId?: string | null;
}

export interface BundleSizeInput {
  projectId: string;
  dir: string;
  baselinePath?: string;
  threadId?: string | null;
}
