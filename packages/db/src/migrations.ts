export const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  name TEXT NOT NULL,
  auth_method TEXT NOT NULL,
  env_var_name TEXT,
  secret_ref TEXT,
  credential_dir TEXT NOT NULL,
  default_model TEXT,
  default_effort TEXT,
  account_label TEXT,
  plan_label TEXT,
  quota_snapshot_json TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT NULL REFERENCES projects(id),
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  title TEXT NOT NULL,
  harness_session_id TEXT,
  model TEXT,
  effort TEXT,
  branch_name TEXT,
  permission_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  last_error TEXT,
  -- Post-release columns (topbar-removal blueprint section 4). Databases created
  -- before these existed are upgraded by the idempotent PRAGMA+ALTER step in
  -- client.ts (ensureThreadColumns), so this stays merge-safe with parallel
  -- migrations such as the mobile branch's Migration 002.
  pinned_at INTEGER,
  archived_at INTEGER,
  last_read_at INTEGER,
  notification_level TEXT NOT NULL DEFAULT 'inherit',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_events (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  seq INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_thread_events_thread_seq ON thread_events(thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id);
`;

/**
 * Context management (blueprint §4): per-(thread, profile) native session
 * mapping. Idempotent CREATE TABLE IF NOT EXISTS so it merges cleanly with
 * other migration entries (e.g. schema_migrations from the mobile branch);
 * MIGRATION_001_SQL is never rewritten.
 */
export const MIGRATION_002_SQL = `
CREATE TABLE IF NOT EXISTS thread_sessions (
  thread_id TEXT NOT NULL REFERENCES threads(id),
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  harness_session_id TEXT NOT NULL,
  context_used_tokens INTEGER,
  context_limit_tokens INTEGER,
  context_used_pct REAL,
  last_compacted_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, profile_id)
);
`;

/**
 * Phase 4 saved browser recipes. Idempotent CREATE TABLE IF NOT EXISTS so it
 * stays merge-safe with parallel migration entries.
 */
export const MIGRATION_003_SQL = `
CREATE TABLE IF NOT EXISTS browser_recipes (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  description TEXT,
  prompt TEXT NOT NULL,
  steps_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_browser_recipes_project ON browser_recipes(project_id);
`;

/**
 * Notes (Google-Keep-style): lightweight text/checklist notes. Idempotent
 * CREATE TABLE IF NOT EXISTS so it stays merge-safe with parallel migrations.
 */
export const MIGRATION_004_SQL = `
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  checklist_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL DEFAULT '[]',
  project_id TEXT NULL REFERENCES projects(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project_id);
CREATE INDEX IF NOT EXISTS idx_notes_archived ON notes(archived, pinned, updated_at DESC);
`;

/**
 * M0 orchestration + chat backend tables (Track A master blueprint §4).
 * Append-only: MIGRATION_001_SQL..004_SQL are never rewritten.
 */
export const MIGRATION_005_SQL = `
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  thread_id TEXT,
  parent_ticket_id TEXT,
  actor_id TEXT NOT NULL,
  task TEXT NOT NULL,
  type TEXT NOT NULL,
  size TEXT,
  effort TEXT,
  eta_minutes INTEGER,
  status TEXT NOT NULL,
  outcome TEXT,
  criteria_json TEXT NOT NULL DEFAULT '[]',
  scope TEXT,
  blockers TEXT,
  workspace_mode TEXT NOT NULL DEFAULT 'shared',
  branch_name TEXT,
  worktree_path TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_holder_id TEXT,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_project ON tickets(project_id);
CREATE INDEX IF NOT EXISTS idx_tickets_thread ON tickets(thread_id);

CREATE TABLE IF NOT EXISTS ticket_steps (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  seq INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  UNIQUE(ticket_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_ticket_steps_ticket ON ticket_steps(ticket_id, seq);

CREATE TABLE IF NOT EXISTS file_locks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  rel_path TEXT NOT NULL,
  holder_profile_id TEXT NOT NULL,
  base_blob_hash TEXT,
  handover_ref TEXT,
  lease_expires_at INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(project_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_file_locks_ticket ON file_locks(ticket_id);

CREATE TABLE IF NOT EXISTS handovers (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  rel_path TEXT NOT NULL,
  base_blob_hash TEXT,
  handover_ref TEXT,
  temp_content TEXT NOT NULL,
  merged_content TEXT,
  status TEXT NOT NULL,
  conflict_summary TEXT,
  actor_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_handovers_project ON handovers(project_id);
CREATE INDEX IF NOT EXISTS idx_handovers_ticket ON handovers(ticket_id);

CREATE TABLE IF NOT EXISTS prompts (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_attachments (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  actor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_attachments_thread ON thread_attachments(thread_id);

CREATE TABLE IF NOT EXISTS thread_queue (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  actor_id TEXT NOT NULL,
  text TEXT NOT NULL,
  attachment_ids_json TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_queue_thread ON thread_queue(thread_id, position);
`;

/**
 * Unified MCP Gateway registry (Phase T1 blueprint). Stores key names only in
 * `env_names_json` — raw secret values live exclusively in SecretStore.
 * Append-only: MIGRATION_001_SQL..005_SQL are never rewritten.
 */
export const MIGRATION_006_SQL = `
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  name TEXT NOT NULL UNIQUE,
  transport TEXT NOT NULL,
  command TEXT,
  args_json TEXT NOT NULL DEFAULT '[]',
  url TEXT,
  env_names_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  scope TEXT NOT NULL DEFAULT 'global',
  project_id TEXT,
  builtin_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_scope ON mcp_servers(scope, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_servers_builtin ON mcp_servers(builtin_id) WHERE builtin_id IS NOT NULL;
`;

/**
 * Persistent project memory (Phase T3 blueprint §2.2).
 * Append-only: MIGRATION_001_SQL..006_SQL are never rewritten.
 */
export const MIGRATION_007_SQL = `
CREATE TABLE IF NOT EXISTS project_memories (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'project',
  project_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_thread_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_memories_scope ON project_memories(scope, project_id, updated_at DESC);
`;

/**
 * Phase T4-T7: SSH hosts, read-only DB connections, managed services,
 * scheduled tasks, and secret requests (name-only credentials live in
 * SecretStore). Append-only: MIGRATION_001_SQL..007_SQL are never rewritten.
 */
export const MIGRATION_008_SQL = `
CREATE TABLE IF NOT EXISTS ssh_hosts (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  label TEXT NOT NULL,
  alias TEXT,
  hostname TEXT NOT NULL,
  user TEXT,
  port INTEGER NOT NULL DEFAULT 22,
  identity_note TEXT,
  remote_runtime_dir TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_hosts_created ON ssh_hosts(created_at ASC);

CREATE TABLE IF NOT EXISTS db_connections (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  label TEXT NOT NULL,
  engine TEXT NOT NULL,
  host TEXT,
  port INTEGER,
  database_name TEXT,
  file_path TEXT,
  ssl_mode TEXT,
  has_secret INTEGER NOT NULL DEFAULT 0,
  read_only INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_db_connections_project ON db_connections(project_id);

CREATE TABLE IF NOT EXISTS service_instances (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  cwd TEXT,
  port INTEGER,
  auto_restart INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'stopped',
  pid INTEGER,
  last_exit_code INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_service_instances_project ON service_instances(project_id);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  thread_id TEXT,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  cron_expression TEXT,
  run_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  last_status TEXT,
  last_error TEXT,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due ON scheduled_tasks(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS secret_requests (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  thread_id TEXT,
  label TEXT NOT NULL,
  reason TEXT NOT NULL,
  env_name TEXT,
  target_scope TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_secret_requests_status ON secret_requests(status, created_at DESC);
`;

/**
 * Phase T8: migration tracking, append-only redacted audit trail, and landing
 * page waitlist signups. Append-only: MIGRATION_001_SQL..008_SQL are never
 * rewritten.
 */
export const MIGRATION_009_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  outcome TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_action ON audit_events(action, created_at DESC);

CREATE TABLE IF NOT EXISTS waitlist_signups (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'web',
  created_at INTEGER NOT NULL
);
`;

/**
 * Phase T9: mesh/Headscale settings, OAuth 2.0 tokens (hashes only), PR
 * watches, plugin marketplace, per-thread MCP overrides, API request
 * collections, and test run history. Append-only: MIGRATION_001_SQL..009_SQL
 * are never rewritten.
 */
export const MIGRATION_010_SQL = `
CREATE TABLE IF NOT EXISTS mesh_settings (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'local_only',
  headscale_submode TEXT NOT NULL DEFAULT 'managed',
  login_server_url TEXT,
  base_domain TEXT,
  embedded_derp_enabled INTEGER NOT NULL DEFAULT 0,
  derp_port INTEGER NOT NULL DEFAULT 3478,
  expose_mcp INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mesh_nodes (
  id TEXT PRIMARY KEY,
  node_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  dns_name TEXT,
  ips_json TEXT NOT NULL DEFAULT '[]',
  user_label TEXT,
  online INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  synced_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL DEFAULT '[]',
  scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_client ON mcp_oauth_tokens(client_id, kind);

CREATE TABLE IF NOT EXISTS pr_watches (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  project_id TEXT,
  repository TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  url TEXT NOT NULL,
  until_state TEXT NOT NULL DEFAULT 'checks',
  status TEXT NOT NULL DEFAULT 'watching',
  last_checks_state TEXT,
  last_review_count INTEGER NOT NULL DEFAULT 0,
  last_comment_count INTEGER NOT NULL DEFAULT 0,
  last_mergeable TEXT,
  last_pr_state TEXT,
  last_checked_at INTEGER,
  poll_interval_ms INTEGER NOT NULL DEFAULT 60000,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_watches_thread_pr ON pr_watches(thread_id, repository, pr_number);
CREATE INDEX IF NOT EXISTS idx_pr_watches_status ON pr_watches(status, last_checked_at);

CREATE TABLE IF NOT EXISTS installed_plugins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  install_path TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  trust_level TEXT NOT NULL DEFAULT 'declarative',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  approved INTEGER NOT NULL DEFAULT 0,
  installed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_marketplaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  index_url TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS thread_mcp_overrides (
  thread_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  enabled INTEGER,
  allowed_tools_json TEXT,
  denied_tools_json TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, server_id)
);

CREATE TABLE IF NOT EXISTS api_collections (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_requests (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  collection_id TEXT,
  name TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  url TEXT NOT NULL,
  headers_json TEXT NOT NULL DEFAULT '[]',
  body TEXT,
  last_status INTEGER,
  last_latency_ms INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_requests_collection ON api_requests(collection_id);

CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  thread_id TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_runs_project ON test_runs(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_kind ON test_runs(kind, created_at DESC);
`;

/**
 * Settings → Threads persistence (singleton row `id = 'default'`).
 * Thread lifecycle columns (`snoozed_until`, `settled_at`, `auto_resume_at`,
 * `auto_resume_cancelled`, `workspace_mode`) are added idempotently via
 * `ensureThreadColumns` in `client.ts`.
 * Append-only: MIGRATION_001_SQL..010_SQL are never rewritten.
 */
export const MIGRATION_011_SQL = `
CREATE TABLE IF NOT EXISTS thread_settings (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

/**
 * BB & T3 Code thread-tree fork importer indexes.
 * Columns (`parent_thread_id`, `fork_source_json`, `import_key`) are added
 * idempotently via `ensureThreadColumns` in `client.ts` before this SQL runs.
 * Append-only: MIGRATION_001_SQL..011_SQL are never rewritten.
 */
export const MIGRATION_012_SQL = `
CREATE INDEX IF NOT EXISTS idx_threads_parent_thread ON threads(parent_thread_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_threads_import_key ON threads(import_key) WHERE import_key IS NOT NULL;
`;

/**
 * Persistent harness update notices captured from CLI checks and live session
 * stderr output (zero secrets — parsed update metadata only).
 * Append-only: MIGRATION_001_SQL..012_SQL are never rewritten.
 */
export const MIGRATION_013_SQL = `
CREATE TABLE IF NOT EXISTS harness_update_notices (
  harness_id TEXT PRIMARY KEY,
  latest_version TEXT,
  message TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'cli',
  detected_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

/**
 * Time & Date settings singleton + calendar events (time-date-calendar
 * blueprint §4). All timestamps are epoch ms UTC INTEGERs; timezone-boundary
 * math happens strictly via Intl at the service edges — zero SQL outside this
 * file. Append-only: MIGRATION_001_SQL..013_SQL are never rewritten.
 */
export const MIGRATION_014_SQL = `
CREATE TABLE IF NOT EXISTS time_settings (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  thread_id TEXT,
  scheduled_task_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL,
  color_token TEXT NOT NULL DEFAULT 'primary',
  reminder_minutes INTEGER,
  status TEXT NOT NULL DEFAULT 'scheduled',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_range ON calendar_events(start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_project ON calendar_events(project_id, start_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_thread ON calendar_events(thread_id, start_at);
`;

/**
 * Fork-safe thread-native subagent indexes (mcp-bridge-and-thread-subagents
 * blueprint §2). Columns (`visibility`, `notify_parent`, `origin_kind`) are
 * added idempotently via `ensureThreadColumns` in `client.ts` before this SQL
 * runs so upgrades never fail on duplicate columns.
 * Append-only: MIGRATION_001_SQL..014_SQL are never rewritten.
 */
export const MIGRATION_015_SQL = `
CREATE INDEX IF NOT EXISTS idx_threads_origin_kind ON threads(origin_kind);
CREATE INDEX IF NOT EXISTS idx_threads_visibility ON threads(visibility);
`;

/**
 * App Connect MCP OAuth metadata columns index (app-connect-mcp-blueprint §4.1).
 * Columns (`oauth_issuer`, `oauth_registration_url`, `oauth_revocation_url`,
 * `oauth_resource_url`, `oauth_last_error`, `oauth_last_tested_at`,
 * `last_tool_count`) are ensured idempotently via `ensureMcpServerColumns`
 * in `client.ts`. Non-secret metadata only — zero tokens in SQLite.
 * Append-only: MIGRATION_001_SQL..015_SQL are never rewritten.
 */
export const MIGRATION_016_SQL = `
CREATE INDEX IF NOT EXISTS idx_mcp_servers_oauth_connected ON mcp_servers(oauth_connected);
`;

/**
 * Endpoint health monitors (priority-dev-tools blueprint D3). Honest
 * last-check result columns stay NULL until the first check actually ran —
 * never fabricated. Non-secret metadata only. Append-only:
 * MIGRATION_001_SQL..016_SQL are never rewritten.
 */
export const MIGRATION_017_SQL = `
CREATE TABLE IF NOT EXISTS health_monitors (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  project_id TEXT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  expected_status INTEGER NOT NULL DEFAULT 200,
  interval_ms INTEGER NOT NULL DEFAULT 60000,
  timeout_ms INTEGER NOT NULL DEFAULT 10000,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_status INTEGER,
  last_latency_ms INTEGER,
  last_ok INTEGER,
  last_error TEXT,
  last_checked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_monitors_due ON health_monitors(enabled, last_checked_at);
`;

/**
 * Mobile Connect v2: revocable paired devices, single-use hashed pairing
 * tokens, Web Push subscriptions, and singleton notification settings.
 * Append-only: MIGRATION_001_SQL..017_SQL are never rewritten.
 */
export const MIGRATION_018_SQL = `
CREATE TABLE IF NOT EXISTS paired_devices (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pairing_tokens (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  pin_hash TEXT,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES paired_devices(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  platform TEXT,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_settings (
  id TEXT PRIMARY KEY,
  default_level TEXT NOT NULL DEFAULT 'all',
  child_level TEXT NOT NULL DEFAULT 'input-only',
  web_enabled INTEGER NOT NULL DEFAULT 1,
  mobile_enabled INTEGER NOT NULL DEFAULT 1,
  active_device_first INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paired_devices_actor ON paired_devices(actor_id);
CREATE INDEX IF NOT EXISTS idx_pairing_tokens_expires ON pairing_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_device ON push_subscriptions(device_id);
CREATE INDEX IF NOT EXISTS idx_pairing_tokens_pin_hash ON pairing_tokens(pin_hash);
`;

/**
 * Thread task-completion ratings (thread-rating-feedback-loop-blueprint §2).
 * Human 1–5 ratings linked to threads (cascade delete on thread removal) with
 * server-derived harness/model attribution. Append-only: MIGRATION_001_SQL..018_SQL
 * are never rewritten.
 */
export const MIGRATION_019_SQL = `
CREATE TABLE IF NOT EXISTS model_ratings (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  turn_key TEXT NOT NULL,
  turn_seq INTEGER,
  profile_id TEXT,
  harness_id TEXT NOT NULL,
  model TEXT,
  task_kind TEXT,
  rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_model_ratings_thread_turn ON model_ratings(thread_id, turn_key);
CREATE INDEX IF NOT EXISTS idx_model_ratings_model ON model_ratings(harness_id, model);
`;

/**
 * Brainstorm dual-surface boards, decisions, and task DAG
 * (brainstorm-dual-surface-blueprint §4). Append-only: MIGRATION_001_SQL..019_SQL
 * are never rewritten.
 */
export const MIGRATION_020_SQL = `
CREATE TABLE IF NOT EXISTS brainstorm_boards (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  thread_id TEXT,
  title TEXT NOT NULL,
  scene_json TEXT NOT NULL,
  semantic_json TEXT NOT NULL,
  ascii_cache TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS brainstorm_decisions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES brainstorm_boards(id) ON DELETE CASCADE,
  node_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','accepted','rejected')),
  rationale TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS brainstorm_tasks (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES brainstorm_boards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  task_kind TEXT NOT NULL DEFAULT 'general',
  est_tokens_p50 INTEGER,
  est_tokens_p90 INTEGER,
  actual_tokens INTEGER,
  calendar_event_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','done')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_brainstorm_boards_thread ON brainstorm_boards(thread_id);
CREATE INDEX IF NOT EXISTS idx_brainstorm_boards_project ON brainstorm_boards(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_brainstorm_decisions_board ON brainstorm_decisions(board_id);
CREATE INDEX IF NOT EXISTS idx_brainstorm_tasks_board ON brainstorm_tasks(board_id);
`;

/**
 * Noodlecup Mobile v2 E2EE relay (noodlecup-mobile-v2-e2ee-blueprint §4.3):
 * single-row host relay config, pinned relay devices (public key only, never
 * a bearer token hash), and single-use hashed relay pairing tokens.
 * Append-only: MIGRATION_001_SQL..020_SQL are never rewritten.
 */
export const MIGRATION_021_SQL = `
CREATE TABLE IF NOT EXISTS relay_config (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  relay_url TEXT,
  room_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS relay_devices (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  device_pub_jwk TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS relay_pairing_tokens (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_relay_pairing_tokens_expires ON relay_pairing_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_relay_devices_revoked ON relay_devices(revoked_at);
`;
