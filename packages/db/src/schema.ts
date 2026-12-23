import { integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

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
