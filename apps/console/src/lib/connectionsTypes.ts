/**
 * Track B (Frontend) mirrored API contract for Phase T4–T7 — Settings UI for
 * Connections, Services, Automations, Secrets & MCP Gateway.
 *
 * These interfaces mirror the Track A backend contract
 * (`docs/phase-t4-t7-backend-tools-and-connections-blueprint.md` §2)
 * byte-for-byte so the console compiles cleanly against the CURRENT
 * `packages/domain` without needing Track A's uncommitted schema edits.
 * When Track A lands, these types converge with the domain schemas.
 *
 * Honesty rules baked into every shape:
 * - Secret VALUES never appear in any record — only key names, booleans
 *   (`hasSecret`, `tokenConfigured`), or `secretRef` strings.
 * - Missing capabilities are explicit (`installed: false`,
 *   `driver_not_installed`, `ok: false` + `error`), never fabricated.
 */

import type { PatchMcpServerInput } from "@noodlecup/domain";

// ---------------------------------------------------------------------------
// MCP Gateway extensions (Track A §2.1 items 1–4)
// ---------------------------------------------------------------------------

/**
 * Extended fields Track A adds to `McpServerRecord`. The console reads them
 * defensively (`record.field ?? default`) so servers served by an older
 * backend simply render defaults instead of crashing.
 */
export interface McpServerExtendedFields {
  /** HTTP header key names only — values live in SecretStore, never here. */
  headerNames: string[];
  oauthClientId: string | null;
  oauthScopes: string[];
  oauthAuthUrl: string | null;
  oauthTokenUrl: string | null;
  oauthConnected: boolean;
  oauthIssuer: string | null;
  oauthRegistrationUrl: string | null;
  oauthRevocationUrl: string | null;
  oauthResourceUrl: string | null;
  oauthLastError: string | null;
  oauthLastTestedAt: number | null;
  lastToolCount: number | null;
  /** `null` = all tools allowed; array = explicit allowlist. */
  allowedTools: string[] | null;
  deniedTools: string[];
}

export type McpAuthKind = "oauth_auto" | "oauth_manual" | "api_key" | "local_creds" | "none";

export type McpOauthHealthState =
  | "not_connected"
  | "configured"
  | "connected"
  | "expiring_soon"
  | "expired"
  | "needs_reauth";

export interface McpOauthHealthSnapshot {
  state: McpOauthHealthState;
  expiresAt: number | null;
  hasRefreshToken: boolean;
  scopes: string[];
  lastError: string | null;
  lastToolCount: number | null;
  lastTestedAt: number | null;
}

export interface McpOauthDiscoverResult {
  ok: true;
  server: McpServerRecordExtended;
  supportsDcr: boolean;
  registeredClient: boolean;
  requiresClientId: boolean;
  scopesSupported: string[];
  dcrError: string | null;
}

export interface McpOauthStartResult {
  authUrl: string;
  state: string;
  discovered?: boolean;
  registeredClient?: boolean;
}

/** Convenience alias: a server record as Track A returns it (extended fields optional). */
export type McpServerRecordExtended = import("@noodlecup/domain").McpServerRecord &
  Partial<McpServerExtendedFields>;

/**
 * Extended body accepted by `PATCH /api/mcp/servers/:id` (and POST create).
 * Write-only secret values (`headerValues`, `oauthClientSecret`) are stored
 * in SecretStore; an empty string deletes an existing ref (Track A §2.1.1).
 */
export interface McpServerPatchExtended {
  headerNames?: string[];
  /** Write-only: key name → secret value. Empty string deletes the ref. */
  headerValues?: Record<string, string>;
  oauthClientId?: string | null;
  /** Write-only; stored as `mcp:<id>:oauth:client_secret`. */
  oauthClientSecret?: string;
  oauthScopes?: string[];
  oauthAuthUrl?: string | null;
  oauthTokenUrl?: string | null;
  oauthConnected?: boolean;
  oauthIssuer?: string | null;
  oauthRegistrationUrl?: string | null;
  oauthRevocationUrl?: string | null;
  oauthResourceUrl?: string | null;
  oauthLastError?: string | null;
  oauthLastTestedAt?: number | null;
  lastToolCount?: number | null;
  allowedTools?: string[] | null;
  deniedTools?: string[];
}

/** Full patch body for the MCP servers endpoint (current domain + Track A extensions). */
export type McpServerPatchInput = PatchMcpServerInput & McpServerPatchExtended;

/** Full create body for the MCP servers endpoint (current domain + Track A extensions). */
export type McpServerCreateInput = import("@noodlecup/domain").CreateMcpServerInput & McpServerPatchExtended;

/** Curated MCP server template (Track A §2.1 item 2). */
export interface McpPresetRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  envNames: string[];
  headerNames: string[];
  docsUrl: string | null;
  authKind?: McpAuthKind;
  oauthScopes?: string[];
  oauthNotes?: string | null;
}

/** Structural MCP server candidate parsed from a host CLI config (Track A §2.1 item 3). */
export interface McpImportCandidate {
  source: "claude" | "codex" | "gemini" | "opencode";
  name: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  /** Key names only — the importer strips literal secret values. */
  envNames: string[];
  headerNames: string[];
  alreadyExists: boolean;
}

/** Status of the opt-in Noodlecup `/mcp` expose endpoint (Track A §2.1 item 4). */
export interface McpExposeStatus {
  enabled: boolean;
  url: string;
  toolCount: number;
  tokenConfigured: boolean;
}

/** One-time bearer token returned ONLY by `POST /api/mcp/expose/rotate-token`. */
export interface McpExposeRotateResult {
  ok: true;
  token: string;
}

// ---------------------------------------------------------------------------
// Secret requests (Track A §2.1 item 5)
// ---------------------------------------------------------------------------

export type SecretRequestScope = "mcp_env" | "mcp_header" | "global" | "database" | "project";
export type SecretRequestStatus = "pending" | "fulfilled" | "cancelled";

export interface SecretRequestRecord {
  id: string;
  actorId: string;
  threadId: string | null;
  label: string;
  reason: string;
  envName: string | null;
  targetScope: SecretRequestScope;
  targetId: string | null;
  status: SecretRequestStatus;
  createdAt: number;
  resolvedAt: number | null;
}

// ---------------------------------------------------------------------------
// SSH connections (Track A §2.1 item 6)
// ---------------------------------------------------------------------------

export interface SshHostRecord {
  id: string;
  actorId: string;
  label: string;
  alias: string | null;
  hostname: string;
  user: string | null;
  port: number;
  identityNote: string | null;
  remoteRuntimeDir: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Body for creating/patching an SSH host (no private key material, ever). */
export interface SshHostInput {
  label?: string;
  alias?: string | null;
  hostname?: string;
  user?: string | null;
  port?: number;
  identityNote?: string | null;
  remoteRuntimeDir?: string | null;
  enabled?: boolean;
}

/** A `Host` block parsed from `~/.ssh/config` — names/hosts only, never keys. */
export interface SshConfigAlias {
  alias: string;
  hostname: string | null;
  user: string | null;
  port: number | null;
}

export interface SshTestResult {
  ok: boolean;
  latencyMs: number;
  hostname: string | null;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Tailscale (Track A §2.1 item 7)
// ---------------------------------------------------------------------------

export interface TailscaleSelfInfo {
  name: string;
  dnsName: string | null;
  ips: string[];
}

export interface TailscalePeer {
  name: string;
  dnsName: string | null;
  ips: string[];
  online: boolean;
  os: string | null;
}

export interface TailscaleStatus {
  installed: boolean;
  loggedIn: boolean;
  self: TailscaleSelfInfo | null;
  peers: TailscalePeer[];
  serveUrl: string | null;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Read-only databases (Track A §2.1 item 8)
// ---------------------------------------------------------------------------

export type DbConnectionEngine = "sqlite" | "postgres" | "mysql";

export interface DbConnectionRecord {
  id: string;
  actorId: string;
  projectId: string | null;
  label: string;
  engine: DbConnectionEngine;
  host: string | null;
  port: number | null;
  databaseName: string | null;
  filePath: string | null;
  sslMode: string | null;
  /** True when a DSN/password is stored in SecretStore — the value itself never appears here. */
  hasSecret: boolean;
  /** Always `true`: Noodlecup only ever opens registered databases read-only. */
  readOnly: true;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Body for creating/patching a DB connection (`secretValue` is write-only). */
export interface DbConnectionInput {
  label?: string;
  engine?: DbConnectionEngine;
  host?: string | null;
  port?: number | null;
  databaseName?: string | null;
  filePath?: string | null;
  sslMode?: string | null;
  /** Write-only DSN or password → SecretStore under `db:<id>:dsn`. */
  secretValue?: string;
  enabled?: boolean;
}

export interface DbTestResult {
  ok: boolean;
  engine: DbConnectionEngine;
  status: "connected" | "driver_not_installed" | "error";
  tables?: string[];
  error: string | null;
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// Managed local services (Track A §2.1 item 9)
// ---------------------------------------------------------------------------

export type ServiceStatus = "stopped" | "running" | "errored";

export interface ServiceInstanceRecord {
  id: string;
  actorId: string;
  projectId: string | null;
  name: string;
  command: string;
  args: string[];
  cwd: string | null;
  port: number | null;
  autoRestart: boolean;
  status: ServiceStatus;
  pid: number | null;
  lastExitCode: number | null;
  createdAt: number;
  updatedAt: number;
}

/** Body for creating a managed service. */
export interface ServiceCreateInput {
  name: string;
  command: string;
  args?: string[];
  cwd?: string | null;
  port?: number | null;
  autoRestart?: boolean;
  /**
   * Phase T9 D7 mirror extension: opt-in persistence backend. `"pty"` is the
   * portable default; `"tmux"` survives server restarts and is only offered
   * when the server reports `tmuxAvailable: true` (honest fallback otherwise).
   * Older servers ignore the field.
   */
  backend?: "pty" | "tmux";
}

/** Tail of a service's bounded ring buffer (`GET /api/services/:id/logs?lines=N`). */
export interface ServiceLogsResult {
  lines: string[];
  /** Present when the server could not read the buffer (honest failure). */
  error?: string | null;
}

// ---------------------------------------------------------------------------
// Scheduled tasks (Track A §2.1 item 10)
// ---------------------------------------------------------------------------

export interface ScheduledTaskRecord {
  id: string;
  actorId: string;
  projectId: string | null;
  threadId: string | null;
  name: string;
  prompt: string;
  cronExpression: string | null;
  runAt: number | null;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: "ok" | "error" | null;
  lastError: string | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** Body for creating/patching a scheduled task. */
export interface ScheduledTaskInput {
  name?: string;
  prompt?: string;
  cronExpression?: string | null;
  runAt?: number | null;
  enabled?: boolean;
  projectId?: string | null;
  threadId?: string | null;
}
