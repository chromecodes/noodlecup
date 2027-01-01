import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * Drizzle table definitions mirroring docs/v1-blueprint.md §4.
 * Executable schema/migrations live in migrations.ts; repositories use
 * node:sqlite prepared statements (see docs/architecture-decisions.md).
 */
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  name: text("name").notNull(),
  rootPath: text("root_path").notNull().unique(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const profiles = sqliteTable("profiles", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  harnessId: text("harness_id").notNull(),
  name: text("name").notNull(),
  authMethod: text("auth_method").notNull(),
  envVarName: text("env_var_name"),
  secretRef: text("secret_ref"),
  credentialDir: text("credential_dir").notNull(),
  defaultModel: text("default_model"),
  defaultEffort: text("default_effort"),
  accountLabel: text("account_label"),
  planLabel: text("plan_label"),
  quotaSnapshotJson: text("quota_snapshot_json"),
  status: text("status").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const threads = sqliteTable("threads", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  /** Nullable: `NULL` marks a projectless thread running in an isolated scratch cwd. */
  projectId: text("project_id").references(() => projects.id),
  profileId: text("profile_id")
    .notNull()
    .references(() => profiles.id),
  title: text("title").notNull(),
  harnessSessionId: text("harness_session_id"),
  model: text("model"),
  effort: text("effort"),
  branchName: text("branch_name"),
  permissionMode: text("permission_mode").notNull(),
  status: text("status").notNull(),
  lastError: text("last_error"),
  // Post-release columns (topbar-removal blueprint §4). Executable migration
  // lives in MIGRATION_001_SQL + the idempotent ensure step in client.ts.
  pinnedAt: integer("pinned_at"),
  archivedAt: integer("archived_at"),
  lastReadAt: integer("last_read_at"),
  notificationLevel: text("notification_level").notNull().default("inherit"),
  snoozedUntil: integer("snoozed_until"),
  settledAt: integer("settled_at"),
  autoResumeAt: integer("auto_resume_at"),
  autoResumeCancelled: integer("auto_resume_cancelled").notNull().default(0),
  workspaceMode: text("workspace_mode").notNull().default("shared"),
  parentThreadId: text("parent_thread_id"),
  forkSourceJson: text("fork_source_json"),
  importKey: text("import_key"),
  visibility: text("visibility").notNull().default("visible"),
  notifyParent: text("notify_parent").notNull().default("off"),
  originKind: text("origin_kind"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * Per-(thread, profile) native session mapping (context blueprint §4).
 * `threads.harness_session_id` stays as a read fallback for legacy rows;
 * all new writes go here keyed by (thread_id, profile_id).
 */
export const threadSessions = sqliteTable(
  "thread_sessions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id),
    profileId: text("profile_id")
      .notNull()
      .references(() => profiles.id),
    harnessSessionId: text("harness_session_id").notNull(),
    contextUsedTokens: integer("context_used_tokens"),
    contextLimitTokens: integer("context_limit_tokens"),
    contextUsedPct: real("context_used_pct"),
    lastCompactedAt: integer("last_compacted_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.profileId] })],
);

export const threadEvents = sqliteTable(
  "thread_events",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id),
    seq: integer("seq").notNull(),
    actorId: text("actor_id").notNull(),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("uq_thread_events_thread_seq").on(t.threadId, t.seq)],
);

/**
 * Saved browser agent recipes (Phase 4): reusable prompt templates, scoped to
 * a project or global (`project_id` NULL). Contains no credentials or cookies.
 */
export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  title: text("title"),
  body: text("body").notNull().default(""),
  kind: text("kind").notNull(),
  checklistJson: text("checklist_json").notNull().default("[]"),
  pinned: integer("pinned").notNull().default(0),
  archived: integer("archived").notNull().default(0),
  tagsJson: text("tags_json").notNull().default("[]"),
  projectId: text("project_id").references(() => projects.id),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const browserRecipes = sqliteTable("browser_recipes", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  projectId: text("project_id").references(() => projects.id),
  name: text("name").notNull(),
  description: text("description"),
  prompt: text("prompt").notNull(),
  stepsJson: text("steps_json"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// ---- M0 orchestration + chat backend (master blueprint §4) ----

export const tickets = sqliteTable("tickets", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  threadId: text("thread_id"),
  parentTicketId: text("parent_ticket_id"),
  actorId: text("actor_id").notNull(),
  task: text("task").notNull(),
  type: text("type").notNull(),
  size: text("size"),
  effort: text("effort"),
  etaMinutes: integer("eta_minutes"),
  status: text("status").notNull(),
  outcome: text("outcome"),
  criteriaJson: text("criteria_json").notNull().default("[]"),
  scope: text("scope"),
  blockers: text("blockers"),
  workspaceMode: text("workspace_mode").notNull().default("shared"),
  branchName: text("branch_name"),
  worktreePath: text("worktree_path"),
  attemptCount: integer("attempt_count").notNull().default(0),
  leaseHolderId: text("lease_holder_id"),
  leaseExpiresAt: integer("lease_expires_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const ticketSteps = sqliteTable(
  "ticket_steps",
  {
    id: text("id").primaryKey(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => tickets.id),
    seq: integer("seq").notNull(),
    actorId: text("actor_id").notNull(),
    role: text("role").notNull(),
    kind: text("kind").notNull(),
    summary: text("summary").notNull(),
    payloadJson: text("payload_json").notNull().default("{}"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("uq_ticket_steps_ticket_seq").on(t.ticketId, t.seq)],
);

export const fileLocks = sqliteTable(
  "file_locks",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => tickets.id),
    relPath: text("rel_path").notNull(),
    holderProfileId: text("holder_profile_id").notNull(),
    baseBlobHash: text("base_blob_hash"),
    handoverRef: text("handover_ref"),
    leaseExpiresAt: integer("lease_expires_at").notNull(),
    acquiredAt: integer("acquired_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("uq_file_locks_project_path").on(t.projectId, t.relPath)],
);

export const handovers = sqliteTable("handovers", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  ticketId: text("ticket_id")
    .notNull()
    .references(() => tickets.id),
  relPath: text("rel_path").notNull(),
  baseBlobHash: text("base_blob_hash"),
  handoverRef: text("handover_ref"),
  tempContent: text("temp_content").notNull(),
  mergedContent: text("merged_content"),
  status: text("status").notNull(),
  conflictSummary: text("conflict_summary"),
  actorId: text("actor_id").notNull(),
  createdAt: integer("created_at").notNull(),
  resolvedAt: integer("resolved_at"),
});

export const prompts = sqliteTable("prompts", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const threadAttachments = sqliteTable("thread_attachments", {
  id: text("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => threads.id),
  actorId: text("actor_id").notNull(),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  kind: text("kind").notNull(),
  storageName: text("storage_name").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const threadQueue = sqliteTable("thread_queue", {
  id: text("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => threads.id),
  actorId: text("actor_id").notNull(),
  text: text("text").notNull(),
  attachmentIdsJson: text("attachment_ids_json").notNull().default("[]"),
  position: integer("position").notNull(),
  createdAt: integer("created_at").notNull(),
});

// ---- Unified MCP Gateway (Phase T1 blueprint) ----

/**
 * Registered MCP servers shared across harnesses. Raw secret values are NEVER
 * stored in SQLite — `env_names_json` stores env var key names only, while
 * values live exclusively in SecretStore under `mcp:<id>:env:<KEY>`.
 */
export const mcpServers = sqliteTable("mcp_servers", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  name: text("name").notNull().unique(),
  transport: text("transport").notNull(),
  command: text("command"),
  argsJson: text("args_json").notNull().default("[]"),
  url: text("url"),
  envNamesJson: text("env_names_json").notNull().default("[]"),
  enabled: integer("enabled").notNull().default(1),
  scope: text("scope").notNull().default("global"),
  projectId: text("project_id"),
  builtinId: text("builtin_id"),
  headerNamesJson: text("header_names_json").notNull().default("[]"),
  oauthClientId: text("oauth_client_id"),
  oauthScopesJson: text("oauth_scopes_json").notNull().default("[]"),
  oauthAuthUrl: text("oauth_auth_url"),
  oauthTokenUrl: text("oauth_token_url"),
  oauthConnected: integer("oauth_connected").notNull().default(0),
  oauthIssuer: text("oauth_issuer"),
  oauthRegistrationUrl: text("oauth_registration_url"),
  oauthRevocationUrl: text("oauth_revocation_url"),
  oauthResourceUrl: text("oauth_resource_url"),
  oauthLastError: text("oauth_last_error"),
  oauthLastTestedAt: integer("oauth_last_tested_at"),
  lastToolCount: integer("last_tool_count"),
  allowedToolsJson: text("allowed_tools_json"),
  deniedToolsJson: text("denied_tools_json").notNull().default("[]"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// ---- Persistent Project Memory (Phase T3 blueprint §2.2) ----

export const projectMemories = sqliteTable("project_memories", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  scope: text("scope").notNull().default("project"),
  projectId: text("project_id"),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  body: text("body").notNull(),
  tagsJson: text("tags_json").notNull().default("[]"),
  sourceThreadId: text("source_thread_id"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// ---- Phase T4-T7 connections, services, schedules, secret requests ----

export const sshHosts = sqliteTable("ssh_hosts", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  label: text("label").notNull(),
  alias: text("alias"),
  hostname: text("hostname").notNull(),
  user: text("user"),
  port: integer("port").notNull().default(22),
  identityNote: text("identity_note"),
  remoteRuntimeDir: text("remote_runtime_dir"),
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const dbConnections = sqliteTable("db_connections", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  projectId: text("project_id"),
  label: text("label").notNull(),
  engine: text("engine").notNull(),
  host: text("host"),
  port: integer("port"),
  databaseName: text("database_name"),
  filePath: text("file_path"),
  sslMode: text("ssl_mode"),
  hasSecret: integer("has_secret").notNull().default(0),
  readOnly: integer("read_only").notNull().default(1),
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const serviceInstances = sqliteTable("service_instances", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  projectId: text("project_id"),
  name: text("name").notNull(),
  command: text("command").notNull(),
  argsJson: text("args_json").notNull().default("[]"),
  cwd: text("cwd"),
  port: integer("port"),
  autoRestart: integer("auto_restart").notNull().default(0),
  status: text("status").notNull().default("stopped"),
  pid: integer("pid"),
  lastExitCode: integer("last_exit_code"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const scheduledTasks = sqliteTable("scheduled_tasks", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  projectId: text("project_id"),
  threadId: text("thread_id"),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  cronExpression: text("cron_expression"),
  runAt: integer("run_at"),
  enabled: integer("enabled").notNull().default(1),
  lastRunAt: integer("last_run_at"),
  lastStatus: text("last_status"),
  lastError: text("last_error"),
  nextRunAt: integer("next_run_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const secretRequests = sqliteTable("secret_requests", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  threadId: text("thread_id"),
  label: text("label").notNull(),
  reason: text("reason").notNull(),
  envName: text("env_name"),
  targetScope: text("target_scope").notNull(),
  targetId: text("target_id"),
  status: text("status").notNull().default("pending"),
  createdAt: integer("created_at").notNull(),
  resolvedAt: integer("resolved_at"),
});

// ---- Phase T8: Migration tracking, audit trail, waitlist ----

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: text("version").primaryKey(),
  appliedAt: integer("applied_at").notNull(),
});

export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    outcome: text("outcome").notNull(),
    metaJson: text("meta_json").notNull().default("{}"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_audit_events_created_at").on(t.createdAt),
    index("idx_audit_events_action").on(t.action, t.createdAt),
  ],
);

export const waitlistSignups = sqliteTable("waitlist_signups", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  source: text("source").notNull().default("web"),
  createdAt: integer("created_at").notNull(),
});

// ---- Phase T9: Mesh/OAuth, PR watching, plugins, thread overrides, API requests, test runs ----

export const meshSettings = sqliteTable("mesh_settings", {
  id: text("id").primaryKey(),
  mode: text("mode").notNull().default("local_only"),
  headscaleSubmode: text("headscale_submode").notNull().default("managed"),
  loginServerUrl: text("login_server_url"),
  baseDomain: text("base_domain"),
  embeddedDerpEnabled: integer("embedded_derp_enabled").notNull().default(0),
  derpPort: integer("derp_port").notNull().default(3478),
  exposeMcp: integer("expose_mcp").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const meshNodes = sqliteTable("mesh_nodes", {
  id: text("id").primaryKey(),
  nodeKey: text("node_key").notNull().unique(),
  name: text("name").notNull(),
  dnsName: text("dns_name"),
  ipsJson: text("ips_json").notNull().default("[]"),
  userLabel: text("user_label"),
  online: integer("online").notNull().default(0),
  lastSeenAt: integer("last_seen_at"),
  syncedAt: integer("synced_at").notNull(),
});

export const mcpOauthClients = sqliteTable("mcp_oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUrisJson: text("redirect_uris_json").notNull().default("[]"),
  scopesJson: text("scopes_json").notNull().default("[]"),
  createdAt: integer("created_at").notNull(),
  revokedAt: integer("revoked_at"),
});

export const mcpOauthTokens = sqliteTable(
  "mcp_oauth_tokens",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    kind: text("kind").notNull(),
    scopesJson: text("scopes_json").notNull().default("[]"),
    expiresAt: integer("expires_at").notNull(),
    revokedAt: integer("revoked_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_mcp_oauth_tokens_client").on(t.clientId, t.kind)],
);

export const prWatches = sqliteTable(
  "pr_watches",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    threadId: text("thread_id").notNull(),
    projectId: text("project_id"),
    repository: text("repository").notNull(),
    prNumber: integer("pr_number").notNull(),
    url: text("url").notNull(),
    untilState: text("until_state").notNull().default("checks"),
    status: text("status").notNull().default("watching"),
    lastChecksState: text("last_checks_state"),
    lastReviewCount: integer("last_review_count").notNull().default(0),
    lastCommentCount: integer("last_comment_count").notNull().default(0),
    lastMergeable: text("last_mergeable"),
    lastPrState: text("last_pr_state"),
    lastCheckedAt: integer("last_checked_at"),
    pollIntervalMs: integer("poll_interval_ms").notNull().default(60000),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("idx_pr_watches_thread_pr").on(t.threadId, t.repository, t.prNumber)],
);

export const installedPlugins = sqliteTable("installed_plugins", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  version: text("version").notNull(),
  sourceType: text("source_type").notNull(),
  sourceRef: text("source_ref").notNull(),
  installPath: text("install_path").notNull(),
  manifestJson: text("manifest_json").notNull(),
  trustLevel: text("trust_level").notNull().default("declarative"),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  enabled: integer("enabled").notNull().default(1),
  approved: integer("approved").notNull().default(0),
  installedAt: integer("installed_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const pluginMarketplaces = sqliteTable("plugin_marketplaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  indexUrl: text("index_url").notNull().unique(),
  enabled: integer("enabled").notNull().default(1),
  lastSyncedAt: integer("last_synced_at"),
  createdAt: integer("created_at").notNull(),
});

export const threadMcpOverrides = sqliteTable(
  "thread_mcp_overrides",
  {
    threadId: text("thread_id").notNull(),
    serverId: text("server_id").notNull(),
    enabled: integer("enabled"),
    allowedToolsJson: text("allowed_tools_json"),
    deniedToolsJson: text("denied_tools_json"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.serverId] })],
);

export const apiCollections = sqliteTable("api_collections", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").notNull(),
  projectId: text("project_id"),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const apiRequests = sqliteTable(
  "api_requests",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    projectId: text("project_id"),
    collectionId: text("collection_id"),
    name: text("name").notNull(),
    method: text("method").notNull().default("GET"),
    url: text("url").notNull(),
    headersJson: text("headers_json").notNull().default("[]"),
    body: text("body"),
    lastStatus: integer("last_status"),
    lastLatencyMs: integer("last_latency_ms"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_api_requests_collection").on(t.collectionId)],
);

export const testRuns = sqliteTable(
  "test_runs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id"),
    threadId: text("thread_id"),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    summaryJson: text("summary_json").notNull().default("{}"),
    artifactIdsJson: text("artifact_ids_json").notNull().default("[]"),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_test_runs_project").on(t.projectId, t.createdAt),
    index("idx_test_runs_kind").on(t.kind, t.createdAt),
  ],
);

// ---- Settings → Threads (singleton row `id = 'default'`) ----

export const threadSettings = sqliteTable("thread_settings", {
  id: text("id").primaryKey(),
  configJson: text("config_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// ---- Persisted harness update notices (Settings → Updates) ----

export const harnessUpdateNotices = sqliteTable("harness_update_notices", {
  harnessId: text("harness_id").primaryKey(),
  latestVersion: text("latest_version"),
  message: text("message").notNull(),
  source: text("source").notNull().default("cli"),
  detectedAt: integer("detected_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// ---- Time & Date settings singleton + calendar events (time-date-calendar blueprint §4) ----

export const timeSettings = sqliteTable("time_settings", {
  id: text("id").primaryKey(),
  configJson: text("config_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const calendarEvents = sqliteTable(
  "calendar_events",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    projectId: text("project_id"),
    threadId: text("thread_id"),
    /** Linked `scheduled_tasks` row (agent prompt schedule), when any. */
    scheduledTaskId: text("scheduled_task_id"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    /** Epoch ms UTC (inclusive). */
    startAt: integer("start_at").notNull(),
    /** Epoch ms UTC (inclusive overlap bound). */
    endAt: integer("end_at").notNull(),
    allDay: integer("all_day").notNull().default(0),
    timezone: text("timezone").notNull(),
    colorToken: text("color_token").notNull().default("primary"),
    reminderMinutes: integer("reminder_minutes"),
    status: text("status").notNull().default("scheduled"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_calendar_events_range").on(t.startAt, t.endAt),
    index("idx_calendar_events_project").on(t.projectId, t.startAt),
    index("idx_calendar_events_thread").on(t.threadId, t.startAt),
  ],
);

// ---- Endpoint health monitors (priority-dev-tools blueprint D3) ----

export const healthMonitors = sqliteTable(
  "health_monitors",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    projectId: text("project_id"),
    name: text("name").notNull(),
    url: text("url").notNull(),
    expectedStatus: integer("expected_status").notNull().default(200),
    intervalMs: integer("interval_ms").notNull().default(60_000),
    timeoutMs: integer("timeout_ms").notNull().default(10_000),
    enabled: integer("enabled").notNull().default(1),
    /** NULL until the first real check ran — honest "not checked yet". */
    lastStatus: integer("last_status"),
    lastLatencyMs: integer("last_latency_ms"),
    lastOk: integer("last_ok"),
    lastError: text("last_error"),
    lastCheckedAt: integer("last_checked_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_health_monitors_due").on(t.enabled, t.lastCheckedAt)],
);

// ---- Mobile Connect v2 (mobile-connect-blueprint §3, MIGRATION_018_SQL) ----

export const pairedDevices = sqliteTable(
  "paired_devices",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopesJson: text("scopes_json").notNull(),
    lastSeenAt: integer("last_seen_at"),
    revokedAt: integer("revoked_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_paired_devices_actor").on(t.actorId)],
);

export const pairingTokens = sqliteTable(
  "pairing_tokens",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    codeHash: text("code_hash").notNull().unique(),
    pinHash: text("pin_hash"),
    expiresAt: integer("expires_at").notNull(),
    consumedAt: integer("consumed_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_pairing_tokens_expires").on(t.expiresAt),
    index("idx_pairing_tokens_pin_hash").on(t.pinHash),
  ],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    deviceId: text("device_id")
      .notNull()
      .references(() => pairedDevices.id),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    platform: text("platform"),
    lastSeenAt: integer("last_seen_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_push_subscriptions_device").on(t.deviceId)],
);

export const notificationSettings = sqliteTable("notification_settings", {
  id: text("id").primaryKey(),
  defaultLevel: text("default_level").notNull().default("all"),
  childLevel: text("child_level").notNull().default("input-only"),
  webEnabled: integer("web_enabled").notNull().default(1),
  mobileEnabled: integer("mobile_enabled").notNull().default(1),
  activeDeviceFirst: integer("active_device_first").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

// ---- Thread task-completion ratings (thread-rating-feedback-loop-blueprint §2, MIGRATION_019_SQL) ----

export const modelRatings = sqliteTable(
  "model_ratings",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    /** `'thread'` for whole-thread ratings, or `String(turnSeq)` for a specific turn. */
    turnKey: text("turn_key").notNull(),
    turnSeq: integer("turn_seq"),
    profileId: text("profile_id"),
    harnessId: text("harness_id").notNull(),
    model: text("model"),
    taskKind: text("task_kind"),
    rating: integer("rating").notNull(),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_model_ratings_thread_turn").on(t.threadId, t.turnKey),
    index("idx_model_ratings_model").on(t.harnessId, t.model),
  ],
);

// ---- Brainstorm dual-surface boards (brainstorm-dual-surface-blueprint §4, MIGRATION_020_SQL) ----

export const brainstormBoards = sqliteTable(
  "brainstorm_boards",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id"),
    threadId: text("thread_id"),
    title: text("title").notNull(),
    sceneJson: text("scene_json").notNull(),
    semanticJson: text("semantic_json").notNull(),
    asciiCache: text("ascii_cache").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_brainstorm_boards_thread").on(t.threadId),
    index("idx_brainstorm_boards_project").on(t.projectId, t.updatedAt),
  ],
);

export const brainstormDecisions = sqliteTable(
  "brainstorm_decisions",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => brainstormBoards.id, { onDelete: "cascade" }),
    nodeId: text("node_id"),
    title: text("title").notNull(),
    status: text("status").notNull(),
    rationale: text("rationale").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_brainstorm_decisions_board").on(t.boardId)],
);

export const brainstormTasks = sqliteTable(
  "brainstorm_tasks",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => brainstormBoards.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    dependsOnJson: text("depends_on_json").notNull().default("[]"),
    taskKind: text("task_kind").notNull().default("general"),
    estTokensP50: integer("est_tokens_p50"),
    estTokensP90: integer("est_tokens_p90"),
    actualTokens: integer("actual_tokens"),
    calendarEventId: text("calendar_event_id"),
    status: text("status").notNull().default("draft"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_brainstorm_tasks_board").on(t.boardId)],
);

// ---- Noodlecup Mobile v2 E2EE relay (noodlecup-mobile-v2-e2ee-blueprint §4.3, MIGRATION_021_SQL) ----

export const relayConfig = sqliteTable("relay_config", {
  id: text("id").primaryKey(),
  enabled: integer("enabled").notNull().default(0),
  relayUrl: text("relay_url"),
  roomId: text("room_id").notNull(),
  epoch: integer("epoch").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const relayDevices = sqliteTable(
  "relay_devices",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull().default(""),
    /** Public identity key only (JWK JSON) — never private material. */
    devicePubJwk: text("device_pub_jwk").notNull(),
    epoch: integer("epoch").notNull().default(0),
    scopesJson: text("scopes_json").notNull().default("[]"),
    createdAt: integer("created_at").notNull(),
    lastSeenAt: integer("last_seen_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [index("idx_relay_devices_revoked").on(t.revokedAt)],
);

export const relayPairingTokens = sqliteTable(
  "relay_pairing_tokens",
  {
    id: text("id").primaryKey(),
    codeHash: text("code_hash").notNull().unique(),
    label: text("label").notNull().default(""),
    expiresAt: integer("expires_at").notNull(),
    consumedAt: integer("consumed_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_relay_pairing_tokens_expires").on(t.expiresAt)],
);
