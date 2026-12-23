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
