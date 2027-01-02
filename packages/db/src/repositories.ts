import { createHash, randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type {
  ApiCollectionRecord,
  ApiRequestHeader,
  ApiRequestRecord,
  AttachmentRecord,
  CalendarColorToken,
  CalendarEventRecord,
  CalendarEventStatus,
  AuditEventRecord,
  AuditOutcome,
  BrainstormBoardRecord,
  BrainstormBoardSummary,
  BrainstormDecisionRecord,
  BrainstormDecisionStatus,
  BrainstormTaskRecord,
  BrainstormTaskStatus,
  BrowserRecipe,
  ChecklistItem,
  CreateApiCollectionInput,
  CreateApiRequestInput,
  CreateBrowserRecipeInput,
  CreateCalendarEventInput,
  CreateNoteInput,
  CreatePluginMarketplaceInput,
  CreateProfileInput,
  CreatePrWatchInput,
  CreateProjectInput,
  CreateQueuedMessageInput,
  CreateThreadInput,
  CreateTicketInput,
  DbConnectionEngine,
  DbConnectionRecord,
  FileLockRecord,
  HandoverRecord,
  HeadscaleSubmode,
  HealthMonitorRecord,
  CreateHealthMonitorInput,
  PatchHealthMonitorInput,
  InstalledPluginRecord,
  McpOauthClientRecord,
  McpOauthTokenKind,
  McpOauthTokenRecord,
  McpScope,
  McpServerRecord,
  McpTransport,
  MemoryScope,
  MeshMode,
  MeshNodeRecord,
  MeshSettingsRecord,
  ModelRatingRecord,
  NormalizedEvent,
  NoteRecord,
  PatchApiCollectionInput,
  PatchApiRequestInput,
  PatchCalendarEventInput,
  PatchNoteInput,
  PatchProfileInput,
  PatchPromptInput,
  PatchProjectInput,
  PatchThreadInput,
  PatchTicketInput,
  PluginMarketplaceRecord,
  PluginSourceType,
  PluginTrustLevel,
  PrWatchRecord,
  PrWatchStatus,
  PrWatchUntilState,
  ProfileRecord,
  ProjectMemoryRecord,
  ProjectRecord,
  PutThreadMcpOverrideInput,
  QueuedMessageRecord,
  RatingTaskKind,
  SavedPromptRecord,
  ScheduledTaskRecord,
  ScheduledTaskStatus,
  SecretRequestRecord,
  SecretRequestStatus,
  SecretTargetScope,
  ServiceInstanceRecord,
  ServiceStatus,
  SshHostRecord,
  TestRunKind,
  TestRunRecord,
  TestRunStatus,
  ThreadEventRecord,
  ThreadMcpOverrideRecord,
  ThreadNotifyParent,
  ThreadOriginKind,
  ThreadRecord,
  ThreadSettings,
  ThreadVisibility,
  TimeSettings,
  UsageBucket,
  UsageHeatmapCell,
  UsageHeatmapRow,
  UsageModelRow,
  UsageProviderRow,
  UsageRange,
  UsageSummary,
  UsageThreadRow,
  ThreadSessionRecord,
  TicketRecord,
  TicketStepRecord,
  UpdateBrowserRecipeInput,
  WaitlistSignupRecord,
  WorkspaceMode,
} from "@noodlecup/domain";
import {
  CANONICAL_USAGE_FIELDS,
  ThreadSettingsSchema,
  TimeSettingsSchema,
  compileExcalidrawToGraph,
  defaultThreadSettings,
  defaultTimeSettings,
  normalizeUsagePayload,
  ratingTurnKey,
  renderGraphAsAscii,
  type CanonicalUsage,
  type CanonicalUsageField,
} from "@noodlecup/domain";
import type { SqliteDb } from "./client.js";
import { dbLocationPath } from "./maintenance.js";
import {
  NotificationSettingsRepository,
  PairedDevicesRepository,
  PairingTokensRepository,
  PushSubscriptionsRepository,
} from "./mobile-repositories.js";
import { DAY_MS, buildBucketTemplates, localDateKey, localDayLabel, localDayStartMs, localHour, localWeekday } from "./usage-window.js";

const now = () => Date.now();
const uid = () => randomUUID();
const DEFAULT_ACTOR = "local-user";

/** Parses one persisted `usage` event payload through the shared normalizer. */
function parseStoredUsage(payloadJson: unknown): CanonicalUsage | null {
  if (typeof payloadJson !== "string") return null;
  try {
    return normalizeUsagePayload(JSON.parse(payloadJson));
  } catch {
    return null;
  }
}

function emptyUsageAggregate(): Record<CanonicalUsageField, number | null> {
  return {
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
  };
}

function addUsageToAggregate(target: Record<CanonicalUsageField, number | null>, usage: CanonicalUsage | null): void {
  if (!usage) return;
  for (const field of CANONICAL_USAGE_FIELDS) {
    const value = usage[field];
    if (typeof value === "number") target[field] = (target[field] ?? 0) + value;
  }
}

// Row mappers: snake_case columns -> camelCase domain records.
function toProject(r: any): ProjectRecord {
  return { id: r.id, actorId: r.actor_id, name: r.name, rootPath: r.root_path, createdAt: r.created_at, updatedAt: r.updated_at };
}
function toProfile(r: any): ProfileRecord {
  return {
    id: r.id, actorId: r.actor_id, harnessId: r.harness_id, name: r.name, authMethod: r.auth_method,
    envVarName: r.env_var_name ?? null, secretRef: r.secret_ref ?? null, credentialDir: r.credential_dir,
    defaultModel: r.default_model ?? null, defaultEffort: r.default_effort ?? null,
    accountLabel: r.account_label ?? null, planLabel: r.plan_label ?? null,
    quotaSnapshotJson: r.quota_snapshot_json ?? null, status: r.status,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toThread(r: any): ThreadRecord {
  const originKind =
    r.origin_kind === "spawn" || r.origin_kind === "fork" || r.origin_kind === "import" || r.origin_kind === "manual"
      ? (r.origin_kind as ThreadOriginKind)
      : null;
  return {
    id: r.id, actorId: r.actor_id, projectId: r.project_id ?? null, profileId: r.profile_id, title: r.title,
    harnessSessionId: r.harness_session_id ?? null, model: r.model ?? null, effort: r.effort ?? null,
    branchName: r.branch_name ?? null,
    permissionMode: r.permission_mode, status: r.status, lastError: r.last_error ?? null,
    pinnedAt: r.pinned_at ?? null, archivedAt: r.archived_at ?? null,
    lastReadAt: r.last_read_at ?? 0, notificationLevel: r.notification_level ?? "inherit",
    snoozedUntil: r.snoozed_until ?? null,
    settledAt: r.settled_at ?? null,
    autoResumeAt: r.auto_resume_at ?? null,
    autoResumeCancelled: Number(r.auto_resume_cancelled ?? 0) !== 0,
    workspaceMode: (r.workspace_mode === "worktree" ? "worktree" : "shared") as WorkspaceMode,
    parentThreadId: r.parent_thread_id ?? null,
    forkSourceJson: r.fork_source_json ?? null,
    importKey: r.import_key ?? null,
    visibility: (r.visibility === "hidden" ? "hidden" : "visible") as ThreadVisibility,
    notifyParent: (r.notify_parent === "auto" ? "auto" : "off") as ThreadNotifyParent,
    originKind,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toEvent(r: any): ThreadEventRecord {
  return { id: r.id, threadId: r.thread_id, seq: r.seq, actorId: r.actor_id, type: r.type, payloadJson: r.payload_json, createdAt: r.created_at };
}
function toBrowserRecipe(r: any): BrowserRecipe {
  return {
    id: r.id, actorId: r.actor_id, projectId: r.project_id ?? null, name: r.name,
    description: r.description ?? null, prompt: r.prompt, stepsJson: r.steps_json ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
function toNote(r: any): NoteRecord {
  return {
    id: r.id, actorId: r.actor_id, title: r.title ?? null, body: r.body ?? "",
    kind: r.kind === "checklist" ? "checklist" : "text",
    checklistItems: parseJsonArray<ChecklistItem>(r.checklist_json),
    pinned: Number(r.pinned ?? 0) !== 0, archived: Number(r.archived ?? 0) !== 0,
    tags: parseJsonArray<string>(r.tags_json),
    projectId: r.project_id ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toThreadSession(r: any): ThreadSessionRecord {
  return {
    threadId: r.thread_id, profileId: r.profile_id, harnessSessionId: r.harness_session_id,
    contextUsedTokens: r.context_used_tokens ?? null, contextLimitTokens: r.context_limit_tokens ?? null,
    contextUsedPct: r.context_used_pct ?? null, lastCompactedAt: r.last_compacted_at ?? null,
    updatedAt: r.updated_at,
  };
}
function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? null;
  try { return JSON.parse(raw); } catch { return raw; }
}
function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === "string") return value.trim() ? [value] : [];
  return [];
}
function normalizeBlockers(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length > 0 ? value.map((v) => String(v)).join("; ") : null;
  const s = String(value).trim();
  return s.length > 0 ? s : null;
}
function toTicket(r: any): TicketRecord {
  return {
    id: r.id, projectId: r.project_id, threadId: r.thread_id ?? null,
    parentTicketId: r.parent_ticket_id ?? null, actorId: r.actor_id, task: r.task,
    type: r.type, size: r.size ?? null, effort: r.effort ?? null,
    etaMinutes: r.eta_minutes === null || r.eta_minutes === undefined ? null : Number(r.eta_minutes),
    status: r.status, outcome: r.outcome ?? null,
    criteria: normalizeStringList(parseJsonValue(r.criteria_json)),
    scope: r.scope ?? null, blockers: r.blockers ?? null,
    workspaceMode: (r.workspace_mode === "worktree" ? "worktree" : "shared") as WorkspaceMode,
    branchName: r.branch_name ?? null, worktreePath: r.worktree_path ?? null,
    attemptCount: Number(r.attempt_count ?? 0),
    leaseHolderId: r.lease_holder_id ?? null,
    leaseExpiresAt: r.lease_expires_at === null || r.lease_expires_at === undefined ? null : Number(r.lease_expires_at),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toTicketStep(r: any): TicketStepRecord {
  return {
    id: r.id, ticketId: r.ticket_id, seq: r.seq, actorId: r.actor_id,
    role: r.role, kind: r.kind, summary: r.summary,
    payload: parseJsonValue(r.payload_json), createdAt: r.created_at,
  };
}
function toFileLock(r: any): FileLockRecord {
  return {
    id: r.id, projectId: r.project_id, ticketId: r.ticket_id, relPath: r.rel_path,
    holderProfileId: r.holder_profile_id, baseBlobHash: r.base_blob_hash ?? null,
    handoverRef: r.handover_ref ?? null, leaseExpiresAt: r.lease_expires_at,
    acquiredAt: r.acquired_at, updatedAt: r.updated_at,
  };
}
function toHandover(r: any): HandoverRecord {
  return {
    id: r.id, projectId: r.project_id, ticketId: r.ticket_id, relPath: r.rel_path,
    baseBlobHash: r.base_blob_hash ?? null, handoverRef: r.handover_ref ?? null,
    tempContent: r.temp_content, mergedContent: r.merged_content ?? null,
    status: r.status, conflictSummary: r.conflict_summary ?? null,
    actorId: r.actor_id, createdAt: r.created_at, resolvedAt: r.resolved_at ?? null,
  };
}
function toPrompt(r: any): SavedPromptRecord {
  return {
    id: r.id, actorId: r.actor_id, title: r.title, content: r.content,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toMcpServer(r: any): McpServerRecord {
  const allowedTools =
    r.allowed_tools_json === null || r.allowed_tools_json === undefined
      ? null
      : parseJsonArray<string>(r.allowed_tools_json);
  return {
    id: r.id,
    actorId: r.actor_id,
    name: r.name,
    transport: (r.transport === "http" ? "http" : "stdio") as McpTransport,
    command: r.command ?? null,
    args: parseJsonArray<string>(r.args_json),
    url: r.url ?? null,
    envNames: parseJsonArray<string>(r.env_names_json),
    enabled: Number(r.enabled ?? 1) !== 0,
    scope: (r.scope === "project" ? "project" : "global") as McpScope,
    projectId: r.project_id ?? null,
    builtinId: r.builtin_id ?? null,
    headerNames: parseJsonArray<string>(r.header_names_json),
    oauthClientId: r.oauth_client_id ?? null,
    oauthScopes: parseJsonArray<string>(r.oauth_scopes_json),
    oauthAuthUrl: r.oauth_auth_url ?? null,
    oauthTokenUrl: r.oauth_token_url ?? null,
    oauthConnected: Number(r.oauth_connected ?? 0) !== 0,
    oauthIssuer: r.oauth_issuer ?? null,
    oauthRegistrationUrl: r.oauth_registration_url ?? null,
    oauthRevocationUrl: r.oauth_revocation_url ?? null,
    oauthResourceUrl: r.oauth_resource_url ?? null,
    oauthLastError: r.oauth_last_error ?? null,
    oauthLastTestedAt: r.oauth_last_tested_at ?? null,
    lastToolCount: r.last_tool_count ?? null,
    allowedTools,
    deniedTools: parseJsonArray<string>(r.denied_tools_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function toProjectMemory(r: any): ProjectMemoryRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    scope: (r.scope === "global" ? "global" : "project") as MemoryScope,
    projectId: r.project_id ?? null,
    title: r.title,
    summary: r.summary,
    body: r.body,
    tags: parseJsonArray<string>(r.tags_json),
    sourceThreadId: r.source_thread_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function toAttachment(r: any): AttachmentRecord {
  return {
    id: r.id, threadId: r.thread_id, actorId: r.actor_id, name: r.name,
    mimeType: r.mime_type, size: Number(r.size),
    kind: r.kind === "image" ? "image" : "file",
    url: `/api/threads/${r.thread_id}/attachments/${r.id}`,
    createdAt: r.created_at,
  };
}
function toQueuedMessage(r: any): QueuedMessageRecord {
  return {
    id: r.id, threadId: r.thread_id, actorId: r.actor_id, text: r.text,
    attachmentIds: parseJsonArray<string>(r.attachment_ids_json),
    position: Number(r.position), createdAt: r.created_at,
  };
}

export class ProjectsRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreateProjectInput): ProjectRecord {
    const ts = now();
    const rec: ProjectRecord = { id: uid(), actorId: input.actorId ?? DEFAULT_ACTOR, name: input.name, rootPath: input.rootPath, createdAt: ts, updatedAt: ts };
    this.db.prepare(`INSERT INTO projects (id,actor_id,name,root_path,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.name, rec.rootPath, rec.createdAt, rec.updatedAt);
    return rec;
  }
  list(): ProjectRecord[] {
    return (this.db.prepare(`SELECT * FROM projects ORDER BY created_at ASC`).all() as any[]).map(toProject);
  }
  get(id: string): ProjectRecord | null {
    const r = this.db.prepare(`SELECT * FROM projects WHERE id=?`).get(id) as any;
    return r ? toProject(r) : null;
  }
  patch(id: string, input: PatchProjectInput): ProjectRecord | null {
    const cur = this.get(id); if (!cur) return null;
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const next = { ...cur, ...clean, updatedAt: now() } as ProjectRecord;
    this.db.prepare(`UPDATE projects SET name=?, root_path=?, updated_at=? WHERE id=?`)
      .run(next.name, next.rootPath, next.updatedAt, id);
    return this.get(id);
  }
  delete(id: string): boolean {
    // No cross-table join; ordered deletes inside one transaction.
    const tQueue = this.db.prepare(`DELETE FROM thread_queue WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tAtt = this.db.prepare(`DELETE FROM thread_attachments WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tSess = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tx = this.db.prepare(`DELETE FROM thread_events WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tx2 = this.db.prepare(`DELETE FROM threads WHERE project_id=?`);
    const hHand = this.db.prepare(`DELETE FROM handovers WHERE project_id=?`);
    const hLocks = this.db.prepare(`DELETE FROM file_locks WHERE project_id=?`);
    const hSteps = this.db.prepare(`DELETE FROM ticket_steps WHERE ticket_id IN (SELECT id FROM tickets WHERE project_id=?)`);
    const hTickets = this.db.prepare(`DELETE FROM tickets WHERE project_id=?`);
    const tx3 = this.db.prepare(`DELETE FROM projects WHERE id=?`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      tQueue.run(id); tAtt.run(id); tSess.run(id); tx.run(id); tx2.run(id);
      hHand.run(id); hLocks.run(id); hSteps.run(id); hTickets.run(id);
      const res = tx3.run(id); this.db.exec("COMMIT"); return Number(res.changes) > 0;
    }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
}

export class ProfilesRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreateProfileInput): ProfileRecord {
    const ts = now(); const id = uid();
    const rec: ProfileRecord = {
      id, actorId: input.actorId ?? DEFAULT_ACTOR, harnessId: input.harnessId, name: input.name,
      authMethod: input.authMethod, envVarName: input.envVarName ?? null,
      secretRef: input.authMethod === "api_key" ? `profile:${id}:secret` : null,
      credentialDir: input.credentialDir ?? "",
      defaultModel: input.defaultModel ?? null, defaultEffort: input.defaultEffort ?? null,
      accountLabel: null, planLabel: null, quotaSnapshotJson: null,
      status: input.authMethod === "api_key" ? "needs_auth" : "needs_auth",
      createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(`INSERT INTO profiles (id,actor_id,harness_id,name,auth_method,env_var_name,secret_ref,credential_dir,default_model,default_effort,account_label,plan_label,quota_snapshot_json,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.harnessId, rec.name, rec.authMethod, rec.envVarName ?? null, rec.secretRef ?? null, rec.credentialDir, rec.defaultModel ?? null, rec.defaultEffort ?? null, rec.accountLabel ?? null, rec.planLabel ?? null, rec.quotaSnapshotJson ?? null, rec.status, rec.createdAt, rec.updatedAt);
    return rec;
  }
  list(): ProfileRecord[] { return (this.db.prepare(`SELECT * FROM profiles ORDER BY created_at ASC`).all() as any[]).map(toProfile); }
  get(id: string): ProfileRecord | null { const r = this.db.prepare(`SELECT * FROM profiles WHERE id=?`).get(id) as any; return r ? toProfile(r) : null; }
  patch(id: string, input: PatchProfileInput): ProfileRecord | null {
    const cur = this.get(id); if (!cur) return null;
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const next = { ...cur, ...clean, updatedAt: now() } as ProfileRecord;
    this.db.prepare(`UPDATE profiles SET name=?,default_model=?,default_effort=?,env_var_name=?,secret_ref=?,credential_dir=?,account_label=?,plan_label=?,quota_snapshot_json=?,status=?,updated_at=? WHERE id=?`)
      .run(next.name, next.defaultModel ?? null, next.defaultEffort ?? null, next.envVarName ?? null, next.secretRef ?? null, next.credentialDir, next.accountLabel ?? null, next.planLabel ?? null, next.quotaSnapshotJson ?? null, next.status, next.updatedAt, id);
    return this.get(id);
  }
  delete(id: string, opts?: { cascade?: boolean; reassignToProfileId?: string }): boolean {
    const targetId = opts?.reassignToProfileId;
    if (targetId) {
      if (targetId === id) throw new Error("cannot reassign threads to the profile being deleted");
      const targetExists = this.db.prepare(`SELECT 1 AS ok FROM profiles WHERE id=?`).get(targetId);
      if (!targetExists) return false;
      const now = Date.now();
      const delSessions = this.db.prepare(`DELETE FROM thread_sessions WHERE profile_id=?`);
      const moveThreads = this.db.prepare(`UPDATE threads SET profile_id=?, harness_session_id=NULL, updated_at=? WHERE profile_id=?`);
      const delProfile = this.db.prepare(`DELETE FROM profiles WHERE id=?`);
      this.db.exec("BEGIN IMMEDIATE");
      try {
        delSessions.run(id);
        moveThreads.run(targetId, now, id);
        const res = delProfile.run(id);
        this.db.exec("COMMIT");
        return Number(res.changes) > 0;
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
    if (!opts?.cascade) {
      const r = this.db.prepare(`DELETE FROM profiles WHERE id=?`).run(id);
      return Number(r.changes) > 0;
    }
    // No cross-table join; ordered deletes inside one transaction.
    const tQueue = this.db.prepare(`DELETE FROM thread_queue WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tAtt = this.db.prepare(`DELETE FROM thread_attachments WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tSess = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tx1 = this.db.prepare(`DELETE FROM thread_events WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tx2 = this.db.prepare(`DELETE FROM threads WHERE profile_id=?`);
    const tx3 = this.db.prepare(`DELETE FROM profiles WHERE id=?`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      tQueue.run(id);
      tAtt.run(id);
      tSess.run(id);
      tx1.run(id);
      tx2.run(id);
      const res = tx3.run(id);
      this.db.exec("COMMIT");
      return Number(res.changes) > 0;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

export interface SubagentThreadSummary {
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
  visibility: ThreadVisibility;
  notifyParent: ThreadNotifyParent;
  originKind: ThreadOriginKind | null;
  depth: number;
}

function toSubagentSummary(r: any): SubagentThreadSummary {
  const originKind =
    r.origin_kind === "spawn" || r.origin_kind === "fork" || r.origin_kind === "import" || r.origin_kind === "manual"
      ? (r.origin_kind as ThreadOriginKind)
      : null;
  return {
    id: String(r.id),
    parentThreadId: r.parent_thread_id ?? null,
    title: String(r.title ?? ""),
    status: String(r.status ?? "idle"),
    model: r.model ?? null,
    profileId: String(r.profile_id),
    harnessId: r.harness_id ?? null,
    updatedAt: Number(r.updated_at ?? 0),
    eventCount: Number(r.event_count ?? 0),
    forkSourceJson: r.fork_source_json ?? null,
    visibility: (r.visibility === "hidden" ? "hidden" : "visible") as ThreadVisibility,
    notifyParent: (r.notify_parent === "auto" ? "auto" : "off") as ThreadNotifyParent,
    originKind,
    depth: Number(r.depth ?? 0),
  };
}

export class ThreadsRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreateThreadInput): ThreadRecord {
    const ts = now();
    const rec: ThreadRecord = {
      id: uid(), actorId: input.actorId ?? DEFAULT_ACTOR, projectId: input.projectId ?? null, profileId: input.profileId,
      title: input.title ?? "New Thread", harnessSessionId: null, model: input.model ?? null, effort: input.effort ?? null,
      branchName: input.branchName ?? null,
      permissionMode: input.permissionMode ?? "prompt", status: "idle", lastError: null,
      // Freshly created threads count as read; legacy rows default to 0 (unread).
      pinnedAt: null, archivedAt: null, lastReadAt: ts, notificationLevel: "inherit",
      snoozedUntil: null, settledAt: null, autoResumeAt: null, autoResumeCancelled: false,
      workspaceMode: input.workspaceMode ?? "shared",
      parentThreadId: input.parentThreadId ?? null,
      forkSourceJson: null,
      importKey: null,
      visibility: input.visibility ?? "visible",
      notifyParent: input.notifyParent ?? "off",
      originKind: input.originKind ?? "manual",
      createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,harness_session_id,model,effort,branch_name,permission_mode,status,last_error,pinned_at,archived_at,last_read_at,notification_level,snoozed_until,settled_at,auto_resume_at,auto_resume_cancelled,workspace_mode,parent_thread_id,fork_source_json,import_key,visibility,notify_parent,origin_kind,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.projectId, rec.profileId, rec.title, rec.harnessSessionId ?? null, rec.model ?? null, rec.effort ?? null, rec.branchName ?? null, rec.permissionMode, rec.status, rec.lastError ?? null, rec.pinnedAt ?? null, rec.archivedAt ?? null, rec.lastReadAt ?? 0, rec.notificationLevel ?? "inherit", rec.snoozedUntil ?? null, rec.settledAt ?? null, rec.autoResumeAt ?? null, rec.autoResumeCancelled ? 1 : 0, rec.workspaceMode ?? "shared", rec.parentThreadId ?? null, rec.forkSourceJson ?? null, rec.importKey ?? null, rec.visibility ?? "visible", rec.notifyParent ?? "off", rec.originKind ?? null, rec.createdAt, rec.updatedAt);
    return rec;
  }
  /** Dedupe lookup for the Old Session Importer (`import:<source>:<id>` keys). */
  findByHarnessSessionId(harnessSessionId: string): ThreadRecord | null {
    const r = this.db.prepare(`SELECT * FROM threads WHERE harness_session_id=? LIMIT 1`).get(harnessSessionId) as any;
    return r ? toThread(r) : null;
  }
  /** Dedupe lookup for forked external imports (`import_key` column, independent of `harness_session_id`). */
  findByImportKey(importKey: string): ThreadRecord | null {
    const r = this.db.prepare(`SELECT * FROM threads WHERE import_key=? LIMIT 1`).get(importKey) as any;
    return r ? toThread(r) : null;
  }
  /** List direct child/subagent threads for a given parent thread ID. */
  listChildren(parentThreadId: string): ThreadRecord[] {
    return (this.db.prepare(`SELECT * FROM threads WHERE parent_thread_id=? ORDER BY created_at ASC, id ASC`).all(parentThreadId) as any[]).map(toThread);
  }
  /**
   * Fetch parent summary (if this thread is a subagent) and all descendant
   * subagent threads with honest `eventCount` and `harnessId` in minimal SQL
   * queries (recursive CTE, zero N+1, cycle-guarded).
   */
  listSubagentsWithCounts(threadId: string): { parent: SubagentThreadSummary | null; subagents: SubagentThreadSummary[] } {
    const current = this.db.prepare(`SELECT id, parent_thread_id FROM threads WHERE id=? LIMIT 1`).get(threadId) as
      | { id: string; parent_thread_id: string | null }
      | undefined;
    if (!current) return { parent: null, subagents: [] };

    let parent: SubagentThreadSummary | null = null;
    if (current.parent_thread_id && current.parent_thread_id !== current.id) {
      const parentRow = this.db
        .prepare(
          `SELECT t.id, t.parent_thread_id, t.title, t.status, t.model, t.profile_id,
                  p.harness_id, t.updated_at, t.fork_source_json, t.visibility, t.notify_parent, t.origin_kind, 0 AS depth,
                  (SELECT COUNT(*) FROM thread_events e WHERE e.thread_id = t.id) AS event_count
           FROM threads t
           LEFT JOIN profiles p ON p.id = t.profile_id
           WHERE t.id = ?
           LIMIT 1`,
        )
        .get(current.parent_thread_id) as any;
      if (parentRow) parent = toSubagentSummary(parentRow);
    }

    const rows = this.db
      .prepare(
        `WITH RECURSIVE tree(id, depth) AS (
           SELECT id, 0 FROM threads WHERE id = ?
           UNION ALL
           SELECT t.id, tree.depth + 1 FROM threads t
           JOIN tree ON t.parent_thread_id = tree.id
           WHERE tree.depth < 16 AND t.id != tree.id
         )
         SELECT t.id, t.parent_thread_id, t.title, t.status, t.model, t.profile_id,
                p.harness_id, t.updated_at, t.fork_source_json, t.visibility, t.notify_parent, t.origin_kind, tree.depth,
                (SELECT COUNT(*) FROM thread_events e WHERE e.thread_id = t.id) AS event_count
         FROM tree
         JOIN threads t ON t.id = tree.id
         LEFT JOIN profiles p ON p.id = t.profile_id
         WHERE tree.depth > 0
         ORDER BY tree.depth ASC, t.created_at ASC, t.id ASC`,
      )
      .all(threadId) as any[];

    const seen = new Set<string>([threadId]);
    const subagents: SubagentThreadSummary[] = [];
    for (const r of rows) {
      const id = String(r.id);
      if (seen.has(id)) continue;
      seen.add(id);
      subagents.push(toSubagentSummary(r));
    }
    return { parent, subagents };
  }
  /** All `import:<source>:<id>` keys currently stored on Noodlecup threads. */
  listImportedSessionKeys(): Set<string> {
    const rows = this.db
      .prepare(`SELECT harness_session_id, import_key FROM threads WHERE harness_session_id LIKE 'import:%' OR import_key IS NOT NULL`)
      .all() as Array<{ harness_session_id: string | null; import_key: string | null }>;
    const out = new Set<string>();
    for (const r of rows) {
      if (r.harness_session_id && r.harness_session_id.startsWith("import:")) out.add(r.harness_session_id);
      if (r.import_key) out.add(r.import_key);
    }
    return out;
  }
  /**
   * Import an external historical session (docs/session-import-blueprint.md §2,
   * docs/bb-and-t3-fork-import-blueprint.md §3):
   * real source timestamps, optional `harnessSessionId` (null in fork mode so
   * the next user turn starts a live session seeded with handoff context),
   * `importKey` for idempotent deduplication, optional `parentThreadId` and
   * `forkSourceJson`, and `lastReadAt = updatedAt` so imported history never
   * raises unread badges.
   */
  createImported(input: {
    title: string;
    harnessSessionId: string | null;
    importKey?: string | null;
    parentThreadId?: string | null;
    forkSourceJson?: string | null;
    visibility?: ThreadVisibility;
    notifyParent?: ThreadNotifyParent;
    originKind?: ThreadOriginKind | null;
    profileId: string;
    projectId?: string | null;
    model?: string | null;
    createdAt: number;
    updatedAt: number;
  }): ThreadRecord {
    const rec: ThreadRecord = {
      id: uid(), actorId: DEFAULT_ACTOR, projectId: input.projectId ?? null, profileId: input.profileId,
      title: input.title, harnessSessionId: input.harnessSessionId, model: input.model ?? null, effort: null,
      branchName: null, permissionMode: "prompt", status: "idle", lastError: null,
      pinnedAt: null, archivedAt: null, lastReadAt: input.updatedAt, notificationLevel: "inherit",
      snoozedUntil: null, settledAt: null, autoResumeAt: null, autoResumeCancelled: false,
      workspaceMode: "shared",
      parentThreadId: input.parentThreadId ?? null,
      forkSourceJson: input.forkSourceJson ?? null,
      importKey: input.importKey ?? null,
      visibility: input.visibility ?? "visible",
      notifyParent: input.notifyParent ?? "off",
      originKind: input.originKind ?? "import",
      createdAt: input.createdAt, updatedAt: input.updatedAt,
    };
    this.db.prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,harness_session_id,model,effort,branch_name,permission_mode,status,last_error,pinned_at,archived_at,last_read_at,notification_level,snoozed_until,settled_at,auto_resume_at,auto_resume_cancelled,workspace_mode,parent_thread_id,fork_source_json,import_key,visibility,notify_parent,origin_kind,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.projectId, rec.profileId, rec.title, rec.harnessSessionId ?? null, rec.model ?? null, rec.effort ?? null, rec.branchName ?? null, rec.permissionMode, rec.status, rec.lastError ?? null, rec.pinnedAt ?? null, rec.archivedAt ?? null, rec.lastReadAt ?? 0, rec.notificationLevel ?? "inherit", rec.snoozedUntil ?? null, rec.settledAt ?? null, rec.autoResumeAt ?? null, rec.autoResumeCancelled ? 1 : 0, rec.workspaceMode ?? "shared", rec.parentThreadId ?? null, rec.forkSourceJson ?? null, rec.importKey ?? null, rec.visibility ?? "visible", rec.notifyParent ?? "off", rec.originKind ?? "import", rec.createdAt, rec.updatedAt);
    return rec;
  }
  /** `undefined` → all threads, `null` → projectless only, id → that project's threads. Pinned first. */
  list(projectId?: string | null): ThreadRecord[] {
    const rows = (projectId === undefined
      ? this.db.prepare(`SELECT * FROM threads ORDER BY pinned_at IS NULL, updated_at DESC, created_at DESC, id ASC`).all()
      : projectId === null
        ? this.db.prepare(`SELECT * FROM threads WHERE project_id IS NULL ORDER BY pinned_at IS NULL, updated_at DESC, created_at DESC, id ASC`).all()
        : this.db.prepare(`SELECT * FROM threads WHERE project_id=? ORDER BY pinned_at IS NULL, updated_at DESC, created_at DESC, id ASC`).all(projectId)) as any[];
    return rows.map(toThread);
  }
  listByProfile(profileId: string): ThreadRecord[] {
    return (this.db.prepare(`SELECT * FROM threads WHERE profile_id=? ORDER BY updated_at DESC, created_at DESC, id ASC`).all(profileId) as any[]).map(toThread);
  }
  get(id: string): ThreadRecord | null { const r = this.db.prepare(`SELECT * FROM threads WHERE id=?`).get(id) as any; return r ? toThread(r) : null; }
  patch(id: string, input: PatchThreadInput): ThreadRecord | null {
    const cur = this.get(id); if (!cur) return null;
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<PatchThreadInput>;
    // Only activity/turn-state transitions bump updatedAt. Metadata, read-state,
    // config, and bookkeeping patches MUST preserve updatedAt so sidebar order
    // and unread state remain invariant.
    const activityChanged =
      (clean.status !== undefined && clean.status !== cur.status) ||
      (clean.lastError !== undefined && clean.lastError !== cur.lastError);
    const updatedAt = activityChanged ? Math.max(now(), cur.updatedAt + 1) : cur.updatedAt;
    const next = { ...cur, ...clean, updatedAt } as ThreadRecord;
    // Clock-skew invariant: explicit unread (0/null) stays 0; positive lastReadAt
    // is clamped >= updatedAt so a slow client clock never leaves a freshly-read
    // thread unread. Computed after updatedAt so combined patches stay consistent.
    if (clean.lastReadAt !== undefined) {
      const rawRead = clean.lastReadAt === null ? 0 : clean.lastReadAt;
      next.lastReadAt = rawRead > 0 ? Math.max(rawRead, next.updatedAt) : 0;
    }
    this.db.prepare(`UPDATE threads SET title=?,profile_id=?,model=?,effort=?,branch_name=?,permission_mode=?,status=?,harness_session_id=?,last_error=?,pinned_at=?,archived_at=?,last_read_at=?,notification_level=?,snoozed_until=?,settled_at=?,auto_resume_at=?,auto_resume_cancelled=?,workspace_mode=?,updated_at=? WHERE id=?`)
      .run(next.title, next.profileId, next.model ?? null, next.effort ?? null, next.branchName ?? null, next.permissionMode, next.status, next.harnessSessionId ?? null, next.lastError ?? null, next.pinnedAt ?? null, next.archivedAt ?? null, next.lastReadAt ?? 0, next.notificationLevel ?? "inherit", next.snoozedUntil ?? null, next.settledAt ?? null, next.autoResumeAt ?? null, next.autoResumeCancelled ? 1 : 0, next.workspaceMode ?? "shared", next.updatedAt, id);
    return this.get(id);
  }
  /** Clear `settled_at` and `snoozed_until` on new real activity without bumping `updated_at`. */
  clearSettledAndSnooze(id: string): void {
    this.db.prepare(`UPDATE threads SET settled_at=NULL, snoozed_until=NULL WHERE id=? AND (settled_at IS NOT NULL OR snoozed_until IS NOT NULL)`).run(id);
  }
  /** Timed snoozes due to wake (`snoozed_until > 0` excludes the `-1` indefinite sentinel). */
  listSnoozedDue(nowMs: number): ThreadRecord[] {
    return (this.db.prepare(`SELECT * FROM threads WHERE snoozed_until IS NOT NULL AND snoozed_until > 0 AND snoozed_until <= ? ORDER BY snoozed_until ASC`).all(nowMs) as any[]).map(toThread);
  }
  /** Scheduled auto-resumes that are due and have not been cancelled by the user. */
  listAutoResumeDue(nowMs: number): ThreadRecord[] {
    return (this.db.prepare(`SELECT * FROM threads WHERE auto_resume_at IS NOT NULL AND auto_resume_at <= ? AND auto_resume_cancelled = 0 ORDER BY auto_resume_at ASC`).all(nowMs) as any[]).map(toThread);
  }
  /** Idle, unsettled threads older than `cutoffMs`, optionally excluding threads with an active/open PR watch. */
  listInactiveForAutoSettle(cutoffMs: number, excludeWithPr: boolean): ThreadRecord[] {
    const sql = excludeWithPr
      ? `SELECT * FROM threads WHERE settled_at IS NULL AND status != 'running' AND updated_at <= ? AND id NOT IN (SELECT thread_id FROM pr_watches WHERE status = 'watching' OR last_pr_state = 'OPEN') ORDER BY updated_at ASC`
      : `SELECT * FROM threads WHERE settled_at IS NULL AND status != 'running' AND updated_at <= ? ORDER BY updated_at ASC`;
    return (this.db.prepare(sql).all(cutoffMs) as any[]).map(toThread);
  }
  /**
   * Fork a thread at `upToSeq`: one atomic transaction creates a new thread
   * (copying project/profile/model/effort/branch/permissionMode, with a clean
   * `harnessSessionId = null` and no copied native session) and clones every
   * `thread_events` row with `seq <= upToSeq`, preserving seq/payload/timestamps.
   * Returns null when the source thread does not exist; throws on out-of-range upToSeq.
   */
  fork(sourceThreadId: string, upToSeq: number, title?: string): ThreadRecord | null {
    const source = this.get(sourceThreadId);
    if (!source) return null;
    if (!Number.isInteger(upToSeq) || upToSeq < 1) throw new Error("upToSeq out of range");
    const maxRow = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(sourceThreadId) as any;
    if (upToSeq > Number(maxRow.m)) throw new Error("upToSeq out of range");
    const ts = now();
    const id = uid();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,harness_session_id,model,effort,branch_name,permission_mode,status,last_error,pinned_at,archived_at,last_read_at,notification_level,visibility,notify_parent,origin_kind,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, source.actorId, source.projectId, source.profileId, title ?? source.title, null, source.model ?? null, source.effort ?? null, source.branchName ?? null, source.permissionMode, "idle", null, null, null, ts, source.notificationLevel ?? "inherit", "visible", "off", "fork", ts, ts);
      const events = this.db.prepare(`SELECT * FROM thread_events WHERE thread_id=? AND seq<=? ORDER BY seq ASC`).all(sourceThreadId, upToSeq) as any[];
      const insertEvent = this.db.prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`);
      for (const e of events) insertEvent.run(uid(), id, e.seq, e.actor_id, e.type, e.payload_json, e.created_at);
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    return this.get(id);
  }
  delete(id: string): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`DELETE FROM thread_queue WHERE thread_id=?`).run(id);
      this.db.prepare(`DELETE FROM thread_attachments WHERE thread_id=?`).run(id);
      this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id=?`).run(id);
      this.db.prepare(`DELETE FROM thread_events WHERE thread_id=?`).run(id);
      const r = this.db.prepare(`DELETE FROM threads WHERE id=?`).run(id);
      this.db.exec("COMMIT"); return Number(r.changes) > 0;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
}

/** Persisted-event batch item shared by import + lossless repair paths. */
export interface ImportBatchEvent {
  event: NormalizedEvent;
  createdAt: number;
}

/** Canonical JSON with sorted object keys (undefined object properties omitted, like JSON.stringify). */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function updateFingerprintHash(
  hash: ReturnType<typeof createHash>,
  createdAt: number,
  canonicalEvent: string,
): void {
  hash.update(`${createdAt}\n${canonicalEvent}\n`);
}

/** Deterministic fingerprint over a freshly parsed imported event batch. */
export function fingerprintImportEvents(events: readonly ImportBatchEvent[]): string {
  const hash = createHash("sha256");
  for (const item of events) {
    updateFingerprintHash(hash, item.createdAt, canonicalJson(item.event));
  }
  return hash.digest("hex");
}

/** True for importer-generated parent→subagent summary events (preserved across repairs). */
export function isImportedSubagentSummaryRow(row: { type: string; payloadJson: string }): boolean {
  if (row.type !== "assistant_message") return false;
  try {
    const parsed = JSON.parse(row.payloadJson) as { text?: unknown };
    const text = typeof parsed.text === "string" ? parsed.text : "";
    return /^(Cloned|Backfilled) \d+ subagent threads? from [^\n]+:/.test(text) && text.includes("noodlecup-thread://");
  } catch {
    return false;
  }
}

export class ThreadEventsRepository {
  constructor(private db: SqliteDb) {}
  /** Append with monotonic per-thread seq (computed and inserted atomically). */
  append(threadId: string, actorId: string, event: NormalizedEvent): ThreadEventRecord {
    const ts = now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(threadId) as any;
      const seq = Number(row.m) + 1;
      const rec: ThreadEventRecord = { id: uid(), threadId, seq, actorId, type: event.type, payloadJson: JSON.stringify(event), createdAt: ts };
      this.db.prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(rec.id, rec.threadId, rec.seq, rec.actorId, rec.type, rec.payloadJson, rec.createdAt);
      this.db.prepare(`UPDATE threads SET updated_at=MAX(updated_at, ?) WHERE id=?`).run(ts, threadId);
      // Real activity (user turn or running turn start) auto-clears settled/snoozed state.
      if (event.type === "user_message" || (event.type === "status" && event.status === "running")) {
        this.db.prepare(`UPDATE threads SET settled_at=NULL, snoozed_until=NULL WHERE id=? AND (settled_at IS NOT NULL OR snoozed_until IS NOT NULL)`).run(threadId);
      }
      this.db.exec("COMMIT");
      return rec;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  /**
   * Import path (Old Session Importer): same monotonic seq append, but with
   * the real historical `createdAt` from the source session. Never bumps
   * `threads.updated_at` backwards (MAX guard keeps the import timestamp).
   */
  appendImported(threadId: string, actorId: string, event: NormalizedEvent, createdAt: number): ThreadEventRecord {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(threadId) as any;
      const seq = Number(row.m) + 1;
      const rec: ThreadEventRecord = { id: uid(), threadId, seq, actorId, type: event.type, payloadJson: JSON.stringify(event), createdAt };
      this.db.prepare(`INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(rec.id, rec.threadId, rec.seq, rec.actorId, rec.type, rec.payloadJson, rec.createdAt);
      this.db.prepare(`UPDATE threads SET updated_at=MAX(updated_at, ?) WHERE id=?`).run(createdAt, threadId);
      this.db.exec("COMMIT");
      return rec;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  /**
   * Batch import path (docs/bb-and-t3-fork-import-blueprint.md §6.2):
   * Inserts all normalized events for one thread inside a single atomic
   * `BEGIN IMMEDIATE` / `COMMIT` transaction with one prepared statement and
   * one `MAX(seq)` lookup. Bumps `threads.updated_at` once via `MAX` guard.
   */
  appendImportedBatch(
    threadId: string,
    actorId: string,
    events: ReadonlyArray<{ event: NormalizedEvent; createdAt: number }>,
  ): { inserted: number; firstSeq: number; lastSeq: number } {
    if (events.length === 0) return { inserted: 0, firstSeq: 0, lastSeq: 0 };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(threadId) as any;
      const startSeq = Number(row.m) + 1;
      const stmt = this.db.prepare(
        `INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`,
      );
      let seq = startSeq;
      let maxCreatedAt = events[0]!.createdAt;
      for (const item of events) {
        if (item.createdAt > maxCreatedAt) maxCreatedAt = item.createdAt;
        stmt.run(uid(), threadId, seq, actorId, item.event.type, JSON.stringify(item.event), item.createdAt);
        seq += 1;
      }
      this.db.prepare(`UPDATE threads SET updated_at=MAX(updated_at, ?) WHERE id=?`).run(maxCreatedAt, threadId);
      this.db.exec("COMMIT");
      return { inserted: events.length, firstSeq: startSeq, lastSeq: seq - 1 };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  /**
   * Fingerprint only the imported portion of a thread's events (always
   * excludes post-import live events with `createdAt > importedAt` and
   * importer-generated subagent summary links). Streaming SQL rows keeps
   * memory bounded on huge threads.
   */
  fingerprintImportedEvents(
    threadId: string,
    importedAt: number,
  ): { fingerprint: string; importedCount: number; preservedCount: number } {
    const hash = createHash("sha256");
    let importedCount = 0;
    let preservedCount = 0;
    const stmt = this.db.prepare(
      `SELECT actor_id, type, payload_json, created_at FROM thread_events WHERE thread_id=? ORDER BY seq ASC`,
    );
    for (const row of stmt.iterate(threadId) as Iterable<any>) {
      const createdAt = Number(row.created_at ?? 0);
      const type = String(row.type ?? "");
      const payloadJson = String(row.payload_json ?? "");
      if (createdAt > importedAt || isImportedSubagentSummaryRow({ type, payloadJson })) {
        preservedCount += 1;
        continue;
      }
      importedCount += 1;
      try {
        updateFingerprintHash(hash, createdAt, canonicalJson(JSON.parse(payloadJson)));
      } catch {
        updateFingerprintHash(hash, createdAt, `raw:${payloadJson}`);
      }
    }
    return { fingerprint: hash.digest("hex"), importedCount, preservedCount };
  }

  /**
   * Atomically replace only the imported portion of a thread when its content
   * differs from the fresh lossless parse. Preserves every post-import live
   * event and subagent summary link (row id / actor / type / payload /
   * createdAt) re-appended after the freshly imported history.
   */
  replaceImportedEvents(
    threadId: string,
    actorId: string,
    events: readonly ImportBatchEvent[],
    importedAt: number,
    precomputedFreshFingerprint?: string,
  ): {
    replaced: boolean;
    beforeImported: number;
    afterImported: number;
    preservedEvents: number;
  } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db
        .prepare(
          `SELECT id, seq, actor_id, type, payload_json, created_at FROM thread_events WHERE thread_id=? ORDER BY seq ASC`,
        )
        .all(threadId) as Array<{
        id: string;
        seq: number;
        actor_id: string;
        type: string;
        payload_json: string;
        created_at: number;
      }>;
      const preserved: typeof rows = [];
      const existingHash = createHash("sha256");
      let existingCount = 0;
      for (const row of rows) {
        if (Number(row.created_at) > importedAt || isImportedSubagentSummaryRow({ type: row.type, payloadJson: row.payload_json })) {
          preserved.push(row);
          continue;
        }
        existingCount += 1;
        try {
          updateFingerprintHash(existingHash, Number(row.created_at), canonicalJson(JSON.parse(row.payload_json)));
        } catch {
          updateFingerprintHash(existingHash, Number(row.created_at), `raw:${row.payload_json}`);
        }
      }
      const freshFingerprint = precomputedFreshFingerprint ?? fingerprintImportEvents(events);
      const existingFingerprint = existingHash.digest("hex");
      if (existingFingerprint === freshFingerprint && existingCount === events.length) {
        this.db.exec("COMMIT");
        return {
          replaced: false,
          beforeImported: existingCount,
          afterImported: existingCount,
          preservedEvents: preserved.length,
        };
      }

      this.db.prepare(`DELETE FROM thread_events WHERE thread_id=?`).run(threadId);
      const insert = this.db.prepare(
        `INSERT INTO thread_events (id,thread_id,seq,actor_id,type,payload_json,created_at) VALUES (?,?,?,?,?,?,?)`,
      );
      let seq = 1;
      let maxCreatedAt = 0;
      for (const item of events) {
        insert.run(uid(), threadId, seq, actorId, item.event.type, JSON.stringify(item.event), item.createdAt);
        if (item.createdAt > maxCreatedAt) maxCreatedAt = item.createdAt;
        seq += 1;
      }
      for (const row of preserved) {
        insert.run(row.id, threadId, seq, row.actor_id, row.type, row.payload_json, row.created_at);
        if (Number(row.created_at) > maxCreatedAt) maxCreatedAt = Number(row.created_at);
        seq += 1;
      }
      if (maxCreatedAt > 0) {
        this.db.prepare(`UPDATE threads SET updated_at=MAX(updated_at, ?) WHERE id=?`).run(maxCreatedAt, threadId);
      }
      this.db.exec("COMMIT");
      return {
        replaced: true,
        beforeImported: existingCount,
        afterImported: events.length,
        preservedEvents: preserved.length,
      };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Fast SQL-side check for whether a thread already has an event containing `needle`. */
  hasEventContaining(threadId: string, needle: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS found FROM thread_events WHERE thread_id=? AND instr(payload_json, ?) > 0 LIMIT 1`)
      .get(threadId, needle) as { found?: number } | undefined;
    return Boolean(row?.found);
  }
  /** Count persisted events for a thread without loading payloads. */
  countByThread(threadId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM thread_events WHERE thread_id=?`).get(threadId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }
  listAfterSeq(threadId: string, afterSeq = 0, limit = 1000): ThreadEventRecord[] {
    return (this.db.prepare(`SELECT * FROM thread_events WHERE thread_id=? AND seq>? ORDER BY seq ASC LIMIT ?`).all(threadId, afterSeq, limit) as any[]).map(toEvent);
  }
  /**
   * Adaptive backward-cursor page loader for large threads.
   *
   * Walks backward from `beforeSeq` (or the latest event) in indexed 64-row
   * chunks — never loading the full thread into memory. Aims to return up to
   * `maxResponses` (default 3) latest response turns within `maxBytes`
   * (default 512 KB) and `maxEvents` (default 240). When even a single
   * response turn exceeds budget, falls back to `mode: "single_loop"` and
   * stops at the nearest tool/thinking loop boundary while guaranteeing ≥1
   * event of forward progress so `oldestSeq` strictly decreases.
   */
  listTailByResponses(
    threadId: string,
    opts: {
      beforeSeq?: number | null;
      maxResponses?: number;
      maxBytes?: number;
      maxEvents?: number;
    } = {},
  ): {
    events: ThreadEventRecord[];
    hasMore: boolean;
    oldestSeq: number | null;
    newestSeq: number | null;
    totalCount: number;
    loadedResponses: number;
    loadedBytes: number;
    mode: "responses" | "single_loop";
  } {
    const maxResponses = Math.max(1, Math.min(20, Math.floor(opts.maxResponses ?? 3)));
    const maxBytes = Math.max(32 * 1024, Math.min(4 * 1024 * 1024, Math.floor(opts.maxBytes ?? 512 * 1024)));
    const maxEvents = Math.max(20, Math.min(1000, Math.floor(opts.maxEvents ?? 240)));
    const totalCount = this.countByThread(threadId);
    const hasCursor = typeof opts.beforeSeq === "number" && Number.isFinite(opts.beforeSeq) && opts.beforeSeq > 0;
    let cursor = hasCursor ? Math.floor(opts.beforeSeq!) : Number.MAX_SAFE_INTEGER;
    const chunkSize = 64;
    const LOOP_TYPES = new Set(["tool_call", "tool_result", "thinking"]);

    const stmt = this.db.prepare(
      `SELECT * FROM thread_events WHERE thread_id=? AND seq<? ORDER BY seq DESC LIMIT ?`,
    );
    const collected: any[] = [];
    let loadedBytes = 0;
    let responsesSeen = 0;
    let mode: "responses" | "single_loop" = "responses";
    let inLoopCluster = false;
    let sawNonLoopAfterLoop = false;
    let exhausted = false;
    let stop = false;

    while (!stop && !exhausted) {
      const rows = stmt.all(threadId, cursor, chunkSize) as any[];
      if (rows.length === 0) {
        exhausted = true;
        break;
      }
      for (const row of rows) {
        const rowType = String(row.type ?? "");
        const rowBytes = typeof row.payload_json === "string" ? row.payload_json.length : 0;
        const isLoopEvent = LOOP_TYPES.has(rowType);

        // If we already hit budget while walking backward inside the FIRST response turn,
        // stop cleanly at the loop boundary so only one loop loads at a time.
        if (collected.length > 0 && (loadedBytes + rowBytes > maxBytes || collected.length >= maxEvents)) {
          if (responsesSeen === 0) {
            mode = "single_loop";
            if (!isLoopEvent || (!inLoopCluster && sawNonLoopAfterLoop)) {
              stop = true;
              break;
            }
            // Even inside one huge loop, cap hard at maxEvents * 1.25 / maxBytes * 1.25 so memory stays bounded.
            if (collected.length >= Math.ceil(maxEvents * 1.25) || loadedBytes >= Math.ceil(maxBytes * 1.25)) {
              stop = true;
              break;
            }
          } else {
            stop = true;
            break;
          }
        }

        collected.push(row);
        loadedBytes += rowBytes;
        cursor = Number(row.seq);

        if (isLoopEvent) {
          inLoopCluster = true;
        } else if (inLoopCluster) {
          inLoopCluster = false;
          sawNonLoopAfterLoop = true;
        }

        if (rowType === "user_message") {
          responsesSeen += 1;
          if (responsesSeen >= maxResponses) {
            stop = true;
            break;
          }
        }
      }
      if (rows.length < chunkSize) {
        exhausted = true;
      }
    }

    collected.reverse();
    const events = collected.map(toEvent);
    const oldestSeq = events.length > 0 ? events[0]!.seq : null;
    const newestSeq = events.length > 0 ? events[events.length - 1]!.seq : null;
    let hasMore = false;
    if (oldestSeq !== null) {
      const earlier = this.db
        .prepare(`SELECT 1 AS found FROM thread_events WHERE thread_id=? AND seq<? LIMIT 1`)
        .get(threadId, oldestSeq) as { found?: number } | undefined;
      hasMore = Boolean(earlier?.found);
    }

    return {
      events,
      hasMore,
      oldestSeq,
      newestSeq,
      totalCount,
      loadedResponses: responsesSeen,
      loadedBytes,
      mode,
    };
  }
  listByThread(threadId: string, limit = 1000): ThreadEventRecord[] { return this.listAfterSeq(threadId, 0, limit); }
  maxSeq(threadId: string): number {
    const r = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(threadId) as any;
    return Number(r.m);
  }
  /**
   * Honest usage aggregation over real persisted `usage` events for a thread.
   * All six canonical fields are summed through the shared normalizer; each
   * field is null when no event carried a finite non-negative number for it —
   * never estimated or fabricated.
   */
  aggregateUsage(threadId: string): Record<CanonicalUsageField, number | null> {
    const rows = this.db.prepare(`SELECT payload_json FROM thread_events WHERE thread_id=? AND type='usage'`).all(threadId) as any[];
    const totals = emptyUsageAggregate();
    for (const row of rows) {
      addUsageToAggregate(totals, parseStoredUsage(row.payload_json));
    }
    return totals;
  }

  /**
   * Honest windowed usage summary over real persisted `usage` events
   * (docs/usage-module-t3-popup-blueprint.md §2). One windowed SQL query
   * joins events → threads → profiles; payload parsing mirrors
   * `aggregateUsage()` numeric rules — a field with no finite non-negative
   * report anywhere in the window stays `null`, never estimated.
   */
  summarizeUsage(opts: {
    sinceMs: number;
    untilMs: number;
    range: UsageRange;
    tzOffsetMin?: number;
  }): UsageSummary {
    const tzOffsetMin = opts.tzOffsetMin ?? -new Date().getTimezoneOffset();
    const rows = this.db.prepare(
      `SELECT e.thread_id, e.created_at, e.payload_json,
              t.title, t.project_id, t.profile_id, t.model AS thread_model,
              p.name AS profile_name, p.harness_id, p.account_label, p.plan_label
       FROM thread_events e
       JOIN threads t ON t.id = e.thread_id
       JOIN profiles p ON p.id = t.profile_id
       WHERE e.type = 'usage' AND e.created_at >= ? AND e.created_at <= ?
       ORDER BY e.created_at ASC`,
    ).all(opts.sinceMs, opts.untilMs) as any[];

    // ---- per-event parsed numbers (honest: invalid/absent → skipped) ----
    interface ParsedEvent {
      threadId: string;
      createdAt: number;
      inputTokens: number | null;
      outputTokens: number | null;
      /** Real reasoning/cache tokens from the payload (null when unreported). */
      reasoningTokens: number | null;
      cacheReadTokens: number | null;
      cacheWriteTokens: number | null;
      costUsd: number | null;
      title: string;
      projectId: string | null;
      profileId: string;
      profileName: string;
      harnessId: string;
      accountLabel: string | null;
      planLabel: string | null;
      model: string | null;
    }
    const events: ParsedEvent[] = [];
    for (const row of rows) {
      const usage = parseStoredUsage(row.payload_json);
      events.push({
        threadId: row.thread_id,
        createdAt: Number(row.created_at),
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        reasoningTokens: usage?.reasoningTokens ?? null,
        cacheReadTokens: usage?.cacheReadTokens ?? null,
        cacheWriteTokens: usage?.cacheWriteTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        title: row.title,
        projectId: row.project_id ?? null,
        profileId: row.profile_id,
        profileName: row.profile_name,
        harnessId: row.harness_id,
        accountLabel: row.account_label ?? null,
        planLabel: row.plan_label ?? null,
        model: row.thread_model ?? null,
      });
    }

    const sumOrNull = (pick: (e: ParsedEvent) => number | null): number | null => {
      let total: number | null = null;
      for (const e of events) {
        const v = pick(e);
        if (v !== null) total = (total ?? 0) + v;
      }
      return total;
    };
    const totalOf = (input: number | null, output: number | null): number | null =>
      input === null && output === null ? null : (input ?? 0) + (output ?? 0);

    // ---- overall totals ----
    const overallInput = sumOrNull((e) => e.inputTokens);
    const overallOutput = sumOrNull((e) => e.outputTokens);
    const overallCost = sumOrNull((e) => e.costUsd);
    const overall = {
      inputTokens: overallInput,
      outputTokens: overallOutput,
      totalTokens: totalOf(overallInput, overallOutput),
      // Real reasoning/cache totals — `null` when no event reported them.
      reasoningTokens: sumOrNull((e) => e.reasoningTokens),
      cacheReadTokens: sumOrNull((e) => e.cacheReadTokens),
      cacheWriteTokens: sumOrNull((e) => e.cacheWriteTokens),
      costUsd: overallCost,
      eventCount: events.length,
      threadCount: new Set(events.map((e) => e.threadId)).size,
      providerCount: new Set(events.map((e) => e.profileId)).size,
    };

    // ---- time-series buckets (templates always cover the window) ----
    const templates = buildBucketTemplates(opts.range, opts.sinceMs, opts.untilMs, tzOffsetMin);
    const bucketState = templates.map((t) => ({
      ...t,
      inputTokens: null as number | null,
      outputTokens: null as number | null,
      costUsd: null as number | null,
      eventCount: 0,
      byProvider: {} as Record<string, { totalTokens: number | null; costUsd: number | null; eventCount: number }>,
    }));
    for (const e of events) {
      const bucket =
        bucketState.find((b) => e.createdAt >= b.startMs && (e.createdAt < b.endMs || (b === bucketState[bucketState.length - 1] && e.createdAt <= b.endMs))) ??
        bucketState[bucketState.length - 1];
      if (!bucket) continue;
      bucket.eventCount += 1;
      if (e.inputTokens !== null) bucket.inputTokens = (bucket.inputTokens ?? 0) + e.inputTokens;
      if (e.outputTokens !== null) bucket.outputTokens = (bucket.outputTokens ?? 0) + e.outputTokens;
      if (e.costUsd !== null) bucket.costUsd = (bucket.costUsd ?? 0) + e.costUsd;
      const slice = (bucket.byProvider[e.profileId] ??= { totalTokens: null, costUsd: null, eventCount: 0 });
      slice.eventCount += 1;
      const evTok = totalOf(e.inputTokens, e.outputTokens);
      if (evTok !== null) slice.totalTokens = (slice.totalTokens ?? 0) + evTok;
      if (e.costUsd !== null) slice.costUsd = (slice.costUsd ?? 0) + e.costUsd;
    }
    const buckets: UsageBucket[] = bucketState.map((b) => ({
      key: b.key,
      label: b.label,
      startMs: b.startMs,
      endMs: b.endMs,
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      costUsd: b.costUsd,
      eventCount: b.eventCount,
      byProvider: b.byProvider,
    }));

    // ---- day×hour heatmap (padded to all calendar days in the window, capped at 30) ----
    const rowIndex = new Map<string, number>();
    const heatmapRows: UsageHeatmapRow[] = [];
    const pushHeatmapDay = (utcMs: number): void => {
      const dateKey = localDateKey(utcMs, tzOffsetMin);
      if (rowIndex.has(dateKey) || heatmapRows.length >= 30) return;
      rowIndex.set(dateKey, heatmapRows.length);
      heatmapRows.push({
        dayIndex: heatmapRows.length,
        dateKey,
        label: localDayLabel(utcMs, tzOffsetMin),
        weekday: localWeekday(utcMs, tzOffsetMin),
      });
    };
    const startDayMs = localDayStartMs(opts.sinceMs, tzOffsetMin);
    const endDayMs = localDayStartMs(opts.untilMs, tzOffsetMin);
    if (opts.range === "3d" || opts.range === "7d" || opts.range === "30d") {
      for (const tpl of templates) pushHeatmapDay(tpl.startMs);
    } else {
      for (let d = startDayMs; d <= endDayMs && heatmapRows.length < 30; d += DAY_MS) {
        pushHeatmapDay(d);
      }
    }
    const cellMap = new Map<string, UsageHeatmapCell>();
    for (const e of events) {
      const dateKey = localDateKey(e.createdAt, tzOffsetMin);
      let dayIndex = rowIndex.get(dateKey);
      if (dayIndex === undefined) {
        dayIndex = heatmapRows.length;
        rowIndex.set(dateKey, dayIndex);
        heatmapRows.push({ dayIndex, dateKey, label: localDayLabel(e.createdAt, tzOffsetMin), weekday: localWeekday(e.createdAt, tzOffsetMin) });
      }
      const hour = localHour(e.createdAt, tzOffsetMin);
      const cellKey = `${dayIndex}:${hour}`;
      let cell = cellMap.get(cellKey);
      if (!cell) {
        cell = { dayIndex, hour, eventCount: 0, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null };
        cellMap.set(cellKey, cell);
      }
      cell.eventCount += 1;
      if (e.inputTokens !== null) cell.inputTokens = (cell.inputTokens ?? 0) + e.inputTokens;
      if (e.outputTokens !== null) cell.outputTokens = (cell.outputTokens ?? 0) + e.outputTokens;
      if (e.costUsd !== null) cell.costUsd = (cell.costUsd ?? 0) + e.costUsd;
      cell.totalTokens = totalOf(cell.inputTokens, cell.outputTokens);
    }
    const heatmap = { rows: heatmapRows, cells: [...cellMap.values()].sort((a, b) => a.dayIndex - b.dayIndex || a.hour - b.hour) };

    // ---- groupings ----
    const providerMap = new Map<string, UsageProviderRow & { threads: Set<string> }>();
    const modelMap = new Map<string, UsageModelRow>();
    const threadMap = new Map<string, UsageThreadRow>();
    for (const e of events) {
      let provider = providerMap.get(e.profileId);
      if (!provider) {
        provider = {
          profileId: e.profileId,
          profileName: e.profileName,
          harnessId: e.harnessId,
          accountLabel: e.accountLabel,
          planLabel: e.planLabel,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
          eventCount: 0,
          threadCount: 0,
          threads: new Set(),
        };
        providerMap.set(e.profileId, provider);
      }
      provider.eventCount += 1;
      provider.threads.add(e.threadId);
      if (e.inputTokens !== null) provider.inputTokens = (provider.inputTokens ?? 0) + e.inputTokens;
      if (e.outputTokens !== null) provider.outputTokens = (provider.outputTokens ?? 0) + e.outputTokens;
      if (e.costUsd !== null) provider.costUsd = (provider.costUsd ?? 0) + e.costUsd;
      provider.totalTokens = totalOf(provider.inputTokens, provider.outputTokens);

      const modelKey = `${e.model ?? ""}\u0000${e.harnessId}`;
      let modelRow = modelMap.get(modelKey);
      if (!modelRow) {
        modelRow = { model: e.model, harnessId: e.harnessId, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: null, eventCount: 0 };
        modelMap.set(modelKey, modelRow);
      }
      modelRow.eventCount += 1;
      if (e.inputTokens !== null) modelRow.inputTokens = (modelRow.inputTokens ?? 0) + e.inputTokens;
      if (e.outputTokens !== null) modelRow.outputTokens = (modelRow.outputTokens ?? 0) + e.outputTokens;
      if (e.costUsd !== null) modelRow.costUsd = (modelRow.costUsd ?? 0) + e.costUsd;
      modelRow.totalTokens = totalOf(modelRow.inputTokens, modelRow.outputTokens);

      let threadRow = threadMap.get(e.threadId);
      if (!threadRow) {
        threadRow = {
          threadId: e.threadId,
          title: e.title,
          projectId: e.projectId,
          profileId: e.profileId,
          harnessId: e.harnessId,
          model: e.model,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
          eventCount: 0,
          lastEventAt: e.createdAt,
        };
        threadMap.set(e.threadId, threadRow);
      }
      threadRow.eventCount += 1;
      threadRow.lastEventAt = Math.max(threadRow.lastEventAt, e.createdAt);
      if (e.inputTokens !== null) threadRow.inputTokens = (threadRow.inputTokens ?? 0) + e.inputTokens;
      if (e.outputTokens !== null) threadRow.outputTokens = (threadRow.outputTokens ?? 0) + e.outputTokens;
      if (e.costUsd !== null) threadRow.costUsd = (threadRow.costUsd ?? 0) + e.costUsd;
      threadRow.totalTokens = totalOf(threadRow.inputTokens, threadRow.outputTokens);
    }
    const byDesc = (a: { totalTokens: number | null; costUsd: number | null }, b: { totalTokens: number | null; costUsd: number | null }): number =>
      (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || (b.costUsd ?? -1) - (a.costUsd ?? -1);
    const byProvider: UsageProviderRow[] = [...providerMap.values()]
      .map(({ threads, ...row }) => ({ ...row, threadCount: threads.size }))
      .sort(byDesc);
    const byModel: UsageModelRow[] = [...modelMap.values()].sort(byDesc);
    const byThread: UsageThreadRow[] = [...threadMap.values()].sort((a, b) => b.lastEventAt - a.lastEventAt);

    return {
      range: opts.range,
      sinceMs: opts.sinceMs,
      untilMs: opts.untilMs,
      tzOffsetMin,
      granularity: opts.range === "24h" || opts.range === "1d" ? "hour" : "day",
      overall,
      buckets,
      heatmap,
      byProvider,
      byModel,
      byThread,
    };
  }
}

/**
 * Per-(thread, profile) native session mapping (blueprint §4). Keyed by the
 * (thread_id, profile_id) primary key so a thread switching profiles never
 * resumes another harness's session ID.
 */
export class ThreadSessionsRepository {
  constructor(private db: SqliteDb) {}
  get(threadId: string, profileId: string): ThreadSessionRecord | null {
    const r = this.db.prepare(`SELECT * FROM thread_sessions WHERE thread_id=? AND profile_id=?`).get(threadId, profileId) as any;
    return r ? toThreadSession(r) : null;
  }
  upsert(input: { threadId: string; profileId: string; harnessSessionId: string }): ThreadSessionRecord {
    const ts = now();
    this.db.prepare(
      `INSERT INTO thread_sessions (thread_id,profile_id,harness_session_id,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(thread_id,profile_id) DO UPDATE SET harness_session_id=excluded.harness_session_id, updated_at=excluded.updated_at`,
    ).run(input.threadId, input.profileId, input.harnessSessionId, ts);
    return this.get(input.threadId, input.profileId)!;
  }
  updateUsage(
    threadId: string,
    profileId: string,
    usage: { usedTokens: number | null; limitTokens: number | null; usedPct: number | null },
  ): ThreadSessionRecord | null {
    if (!this.get(threadId, profileId)) return null;
    this.db.prepare(
      `UPDATE thread_sessions SET context_used_tokens=?, context_limit_tokens=?, context_used_pct=?, updated_at=? WHERE thread_id=? AND profile_id=?`,
    ).run(usage.usedTokens, usage.limitTokens, usage.usedPct, now(), threadId, profileId);
    return this.get(threadId, profileId);
  }
  markCompacted(threadId: string, profileId: string): ThreadSessionRecord | null {
    if (!this.get(threadId, profileId)) return null;
    const ts = now();
    this.db.prepare(`UPDATE thread_sessions SET last_compacted_at=?, updated_at=? WHERE thread_id=? AND profile_id=?`).run(ts, ts, threadId, profileId);
    return this.get(threadId, profileId);
  }
  deleteByThreadProfile(threadId: string, profileId: string): boolean {
    const r = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id=? AND profile_id=?`).run(threadId, profileId);
    return Number(r.changes) > 0;
  }
  deleteByThread(threadId: string): number {
    const r = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id=?`).run(threadId);
    return Number(r.changes);
  }
  deleteByProfile(profileId: string): number {
    const r = this.db.prepare(`DELETE FROM thread_sessions WHERE profile_id=?`).run(profileId);
    return Number(r.changes);
  }
}

/**
 * Saved browser agent recipes (Phase 4): reusable prompt templates scoped to a
 * project or global (`project_id IS NULL`).
 */
export class BrowserRecipesRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreateBrowserRecipeInput): BrowserRecipe {
    const ts = now();
    const rec: BrowserRecipe = {
      id: uid(), actorId: DEFAULT_ACTOR, projectId: input.projectId ?? null, name: input.name,
      description: input.description ?? null, prompt: input.prompt,
      stepsJson: input.stepsJson ?? null, createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(
      `INSERT INTO browser_recipes (id,actor_id,project_id,name,description,prompt,steps_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(rec.id, rec.actorId, rec.projectId, rec.name, rec.description, rec.prompt, rec.stepsJson, rec.createdAt, rec.updatedAt);
    return rec;
  }
  /**
   * `undefined` → every recipe, `null` → global recipes only, project id →
   * that project's recipes plus global recipes (project-scoped first).
   */
  list(projectId?: string | null): BrowserRecipe[] {
    const rows = (projectId === undefined
      ? this.db.prepare(`SELECT * FROM browser_recipes ORDER BY updated_at DESC`).all()
      : projectId === null
        ? this.db.prepare(`SELECT * FROM browser_recipes WHERE project_id IS NULL ORDER BY updated_at DESC`).all()
        : this.db.prepare(
            `SELECT * FROM browser_recipes WHERE project_id=? OR project_id IS NULL ORDER BY project_id IS NULL, updated_at DESC`,
          ).all(projectId)) as any[];
    return rows.map(toBrowserRecipe);
  }
  get(id: string): BrowserRecipe | null {
    const r = this.db.prepare(`SELECT * FROM browser_recipes WHERE id=?`).get(id) as any;
    return r ? toBrowserRecipe(r) : null;
  }
  update(id: string, input: UpdateBrowserRecipeInput): BrowserRecipe | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: BrowserRecipe = {
      ...cur,
      projectId: input.projectId !== undefined ? input.projectId : cur.projectId,
      name: input.name !== undefined ? input.name : cur.name,
      description: input.description !== undefined ? input.description : cur.description,
      prompt: input.prompt !== undefined ? input.prompt : cur.prompt,
      stepsJson: input.stepsJson !== undefined ? input.stepsJson : cur.stepsJson,
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE browser_recipes SET project_id=?,name=?,description=?,prompt=?,steps_json=?,updated_at=? WHERE id=?`,
    ).run(next.projectId, next.name, next.description, next.prompt, next.stepsJson, next.updatedAt, id);
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM browser_recipes WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export interface ListNotesOptions {
  /** `undefined` → unarchived only; `true` → archived only; `false` → everything. */
  archived?: boolean;
  tag?: string;
  q?: string;
  projectId?: string | null;
}

/** Lightweight Google-Keep-style notes. All SQL lives here (packages/db). */
export class NotesRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreateNoteInput): NoteRecord {
    const ts = now();
    const rec: NoteRecord = {
      id: uid(), actorId: DEFAULT_ACTOR,
      title: input.title ?? null, body: input.body ?? "",
      kind: input.kind ?? "text",
      checklistItems: input.checklistItems ?? [],
      pinned: input.pinned ?? false, archived: input.archived ?? false,
      tags: input.tags ?? [], projectId: input.projectId ?? null,
      createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(
      `INSERT INTO notes (id,actor_id,title,body,kind,checklist_json,pinned,archived,tags_json,project_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(rec.id, rec.actorId, rec.title, rec.body, rec.kind, JSON.stringify(rec.checklistItems), rec.pinned ? 1 : 0, rec.archived ? 1 : 0, JSON.stringify(rec.tags), rec.projectId, rec.createdAt, rec.updatedAt);
    return rec;
  }
  list(opts: ListNotesOptions = {}): NoteRecord[] {
    const clauses: string[] = [];
    const params: Array<string | null> = [];
    if (opts.archived === undefined) clauses.push(`archived=0`);
    else if (opts.archived === true) { clauses.push(`archived=1`); }
    // archived === false → no clause (everything).
    if (opts.projectId !== undefined) { clauses.push(`project_id=?`); params.push(opts.projectId); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    let rows = (this.db.prepare(`SELECT * FROM notes ${where} ORDER BY pinned DESC, updated_at DESC`).all(...params) as any[]).map(toNote);
    if (opts.tag) rows = rows.filter((n) => n.tags.includes(opts.tag!));
    if (opts.q) {
      const needle = opts.q.toLowerCase();
      rows = rows.filter((n) =>
        (n.title ?? "").toLowerCase().includes(needle) ||
        n.body.toLowerCase().includes(needle) ||
        n.tags.some((t) => t.toLowerCase().includes(needle)) ||
        n.checklistItems.some((i) => i.text.toLowerCase().includes(needle)));
    }
    return rows;
  }
  get(id: string): NoteRecord | null {
    const r = this.db.prepare(`SELECT * FROM notes WHERE id=?`).get(id) as any;
    return r ? toNote(r) : null;
  }
  patch(id: string, input: PatchNoteInput): NoteRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: NoteRecord = {
      ...cur,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.checklistItems !== undefined ? { checklistItems: input.checklistItems } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE notes SET title=?,body=?,kind=?,checklist_json=?,pinned=?,archived=?,tags_json=?,project_id=?,updated_at=? WHERE id=?`,
    ).run(next.title, next.body, next.kind, JSON.stringify(next.checklistItems), next.pinned ? 1 : 0, next.archived ? 1 : 0, JSON.stringify(next.tags), next.projectId, next.updatedAt, id);
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM notes WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

// ---- M0 orchestration repositories (Track A blueprint §4) ----

export class TicketsRepository {
  constructor(private db: SqliteDb) {}
  private normalizeCriteria(value: unknown): string[] {
    if (Array.isArray(value)) return value.map((v) => String(v));
    if (typeof value === "string") {
      return value
        .split(/\r?\n|;/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    }
    return [];
  }
  create(input: CreateTicketInput): TicketRecord {
    const ts = now();
    const rec: TicketRecord = {
      id: uid(),
      projectId: input.projectId,
      threadId: input.threadId ?? null,
      parentTicketId: input.parentTicketId ?? null,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      task: input.task,
      type: input.type,
      size: input.size ?? null,
      effort: input.effort ?? null,
      etaMinutes: input.etaMinutes ?? null,
      status: "open",
      outcome: null,
      criteria: this.normalizeCriteria(input.criteria ?? []),
      scope: input.scope ?? null,
      blockers: null,
      workspaceMode: input.workspaceMode ?? "shared",
      branchName: null,
      worktreePath: null,
      attemptCount: 0,
      leaseHolderId: null,
      leaseExpiresAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db.prepare(
      `INSERT INTO tickets (id,project_id,thread_id,parent_ticket_id,actor_id,task,type,size,effort,eta_minutes,status,outcome,criteria_json,scope,blockers,workspace_mode,branch_name,worktree_path,attempt_count,lease_holder_id,lease_expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      rec.id, rec.projectId, rec.threadId, rec.parentTicketId, rec.actorId, rec.task, rec.type,
      rec.size, rec.effort, rec.etaMinutes, rec.status, rec.outcome, JSON.stringify(rec.criteria),
      rec.scope, rec.blockers, rec.workspaceMode, rec.branchName, rec.worktreePath, rec.attemptCount,
      rec.leaseHolderId, rec.leaseExpiresAt, rec.createdAt, rec.updatedAt,
    );
    return rec;
  }
  list(filter: { projectId?: string; status?: string } = {}): TicketRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.projectId !== undefined) { clauses.push("project_id=?"); params.push(filter.projectId); }
    if (filter.status !== undefined) { clauses.push("status=?"); params.push(filter.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM tickets ${where} ORDER BY created_at ASC`).all(...params) as any[]).map(toTicket);
  }
  get(id: string): TicketRecord | null {
    const r = this.db.prepare(`SELECT * FROM tickets WHERE id=?`).get(id) as any;
    return r ? toTicket(r) : null;
  }
  private writePatch(id: string, patch: Partial<TicketRecord>): TicketRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: TicketRecord = { ...cur, ...patch, updatedAt: now() };
    this.db.prepare(
      `UPDATE tickets SET thread_id=?, parent_ticket_id=?, status=?, outcome=?, criteria_json=?, scope=?, blockers=?, workspace_mode=?, branch_name=?, worktree_path=?, attempt_count=?, lease_holder_id=?, lease_expires_at=?, updated_at=? WHERE id=?`,
    ).run(
      next.threadId, next.parentTicketId, next.status, next.outcome, JSON.stringify(next.criteria),
      next.scope, next.blockers, next.workspaceMode, next.branchName, next.worktreePath,
      next.attemptCount, next.leaseHolderId, next.leaseExpiresAt, next.updatedAt, id,
    );
    return this.get(id);
  }
  patch(id: string, input: PatchTicketInput): TicketRecord | null {
    const patch: Partial<TicketRecord> = {};
    if (input.status !== undefined) patch.status = input.status;
    if (input.outcome !== undefined) patch.outcome = input.outcome ?? null;
    if (input.blockers !== undefined) patch.blockers = normalizeBlockers(input.blockers);
    if (input.scope !== undefined) patch.scope = input.scope ?? null;
    if (input.criteria !== undefined) patch.criteria = this.normalizeCriteria(input.criteria);
    return this.writePatch(id, patch);
  }
  /** Internal typed mutation used by orchestration engines (keeps actor/type/name immutable). */
  updateAssigned(id: string, ownerId: string, input: Partial<Pick<TicketRecord, "threadId" | "workspaceMode" | "branchName" | "worktreePath">>): TicketRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    if (cur.actorId !== ownerId) return null;
    return this.writePatch(id, input);
  }
  update(id: string, patch: Partial<Pick<TicketRecord,
    "threadId" | "parentTicketId" | "status" | "outcome" | "criteria" | "scope" | "blockers" |
    "workspaceMode" | "branchName" | "worktreePath" | "attemptCount" | "leaseHolderId" | "leaseExpiresAt"
  >>): TicketRecord | null {
    return this.writePatch(id, patch);
  }
  setLease(id: string, holderId: string | null, expiresAt: number | null): TicketRecord | null {
    return this.writePatch(id, { leaseHolderId: holderId, leaseExpiresAt: expiresAt });
  }
  listWithExpiredLeases(at: number): TicketRecord[] {
    return (this.db.prepare(
      `SELECT * FROM tickets WHERE lease_holder_id IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? ORDER BY created_at ASC`,
    ).all(at) as any[]).map(toTicket);
  }
}

export class TicketStepsRepository {
  constructor(private db: SqliteDb) {}
  /** Atomic append with monotonic per-ticket seq (safe under concurrent writers). */
  append(input: {
    ticketId: string;
    actorId?: string;
    role: string;
    kind: string;
    summary: string;
    payload?: unknown;
  }): TicketStepRecord {
    const ts = now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM ticket_steps WHERE ticket_id=?`).get(input.ticketId) as any;
      const seq = Number(row.m) + 1;
      const rec: TicketStepRecord = {
        id: uid(),
        ticketId: input.ticketId,
        seq,
        actorId: input.actorId ?? DEFAULT_ACTOR,
        role: input.role,
        kind: input.kind,
        summary: input.summary,
        payload: input.payload ?? {},
        createdAt: ts,
      };
      this.db.prepare(
        `INSERT INTO ticket_steps (id,ticket_id,seq,actor_id,role,kind,summary,payload_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      ).run(rec.id, rec.ticketId, rec.seq, rec.actorId, rec.role, rec.kind, rec.summary, JSON.stringify(rec.payload), rec.createdAt);
      this.db.prepare(`UPDATE tickets SET updated_at=? WHERE id=?`).run(ts, input.ticketId);
      this.db.exec("COMMIT");
      return rec;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  listByTicket(ticketId: string): TicketStepRecord[] {
    return (this.db.prepare(`SELECT * FROM ticket_steps WHERE ticket_id=? ORDER BY seq ASC`).all(ticketId) as any[]).map(toTicketStep);
  }
  latest(ticketId: string): TicketStepRecord | null {
    const r = this.db.prepare(`SELECT * FROM ticket_steps WHERE ticket_id=? ORDER BY seq DESC LIMIT 1`).get(ticketId) as any;
    return r ? toTicketStep(r) : null;
  }
}

export type LockAcquireResult =
  | { acquired: true; lock: FileLockRecord }
  | { acquired: false; lock: FileLockRecord };

export class FileLocksRepository {
  constructor(private db: SqliteDb) {}
  listByProject(projectId: string): FileLockRecord[] {
    return (this.db.prepare(`SELECT * FROM file_locks WHERE project_id=? ORDER BY acquired_at ASC`).all(projectId) as any[]).map(toFileLock);
  }
  listByTicket(ticketId: string): FileLockRecord[] {
    return (this.db.prepare(`SELECT * FROM file_locks WHERE ticket_id=? ORDER BY acquired_at ASC`).all(ticketId) as any[]).map(toFileLock);
  }
  listAll(): FileLockRecord[] {
    return (this.db.prepare(`SELECT * FROM file_locks ORDER BY acquired_at ASC`).all() as any[]).map(toFileLock);
  }
  get(id: string): FileLockRecord | null {
    const r = this.db.prepare(`SELECT * FROM file_locks WHERE id=?`).get(id) as any;
    return r ? toFileLock(r) : null;
  }
  getByPath(projectId: string, relPath: string): FileLockRecord | null {
    const r = this.db.prepare(`SELECT * FROM file_locks WHERE project_id=? AND rel_path=?`).get(projectId, relPath) as any;
    return r ? toFileLock(r) : null;
  }
  /**
   * Atomic acquire: an active lock held by someone else conflicts; an expired
   * lock is reclaimable; re-acquiring the same ticket/holder refreshes lease.
   */
  tryAcquire(input: {
    projectId: string;
    ticketId: string;
    relPath: string;
    holderProfileId: string;
    leaseExpiresAt: number;
    baseBlobHash?: string | null;
    handoverRef?: string | null;
    at?: number;
  }): LockAcquireResult {
    const ts = input.at ?? now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existingRow = this.db.prepare(`SELECT * FROM file_locks WHERE project_id=? AND rel_path=?`).get(input.projectId, input.relPath) as any;
      const existing = existingRow ? toFileLock(existingRow) : null;
      const active = existing !== null && existing.leaseExpiresAt > ts;
      const sameOwner = existing !== null && existing.ticketId === input.ticketId && existing.holderProfileId === input.holderProfileId;
      if (existing && active && !sameOwner) {
        this.db.exec("COMMIT");
        return { acquired: false, lock: existing };
      }
      if (existing) {
        this.db.prepare(
          `UPDATE file_locks SET ticket_id=?, holder_profile_id=?, base_blob_hash=?, handover_ref=?, lease_expires_at=?, acquired_at=?, updated_at=? WHERE id=?`,
        ).run(
          input.ticketId, input.holderProfileId, input.baseBlobHash ?? null, input.handoverRef ?? null,
          input.leaseExpiresAt, sameOwner ? existing.acquiredAt : ts, ts, existing.id,
        );
        const fresh = this.get(existing.id)!;
        this.db.exec("COMMIT");
        return { acquired: true, lock: fresh };
      }
      const rec: FileLockRecord = {
        id: uid(),
        projectId: input.projectId,
        ticketId: input.ticketId,
        relPath: input.relPath,
        holderProfileId: input.holderProfileId,
        baseBlobHash: input.baseBlobHash ?? null,
        handoverRef: input.handoverRef ?? null,
        leaseExpiresAt: input.leaseExpiresAt,
        acquiredAt: ts,
        updatedAt: ts,
      };
      this.db.prepare(
        `INSERT INTO file_locks (id,project_id,ticket_id,rel_path,holder_profile_id,base_blob_hash,handover_ref,lease_expires_at,acquired_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).run(rec.id, rec.projectId, rec.ticketId, rec.relPath, rec.holderProfileId, rec.baseBlobHash, rec.handoverRef, rec.leaseExpiresAt, rec.acquiredAt, rec.updatedAt);
      this.db.exec("COMMIT");
      return { acquired: true, lock: rec };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  renew(id: string, leaseExpiresAt: number): FileLockRecord | null {
    this.db.prepare(`UPDATE file_locks SET lease_expires_at=?, updated_at=? WHERE id=?`).run(leaseExpiresAt, now(), id);
    return this.get(id);
  }
  /** Deletes the lock row and returns the released record (or null if absent). */
  release(id: string): FileLockRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    this.db.prepare(`DELETE FROM file_locks WHERE id=?`).run(id);
    return cur;
  }
  deleteByTicket(ticketId: string): FileLockRecord[] {
    const locks = this.listByTicket(ticketId);
    if (locks.length > 0) this.db.prepare(`DELETE FROM file_locks WHERE ticket_id=?`).run(ticketId);
    return locks;
  }
  listExpired(at: number): FileLockRecord[] {
    return (this.db.prepare(`SELECT * FROM file_locks WHERE lease_expires_at <= ? ORDER BY acquired_at ASC`).all(at) as any[]).map(toFileLock);
  }
}

export class HandoversRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    projectId: string;
    ticketId: string;
    relPath: string;
    baseBlobHash?: string | null;
    handoverRef?: string | null;
    tempContent: string;
    mergedContent?: string | null;
    status?: HandoverRecord["status"];
    conflictSummary?: string | null;
    actorId?: string;
    resolvedAt?: number | null;
  }): HandoverRecord {
    const ts = now();
    const rec: HandoverRecord = {
      id: uid(),
      projectId: input.projectId,
      ticketId: input.ticketId,
      relPath: input.relPath,
      baseBlobHash: input.baseBlobHash ?? null,
      handoverRef: input.handoverRef ?? null,
      tempContent: input.tempContent,
      mergedContent: input.mergedContent ?? null,
      status: input.status ?? "pending",
      conflictSummary: input.conflictSummary ?? null,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      createdAt: ts,
      resolvedAt: input.resolvedAt ?? null,
    };
    this.db.prepare(
      `INSERT INTO handovers (id,project_id,ticket_id,rel_path,base_blob_hash,handover_ref,temp_content,merged_content,status,conflict_summary,actor_id,created_at,resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      rec.id, rec.projectId, rec.ticketId, rec.relPath, rec.baseBlobHash, rec.handoverRef,
      rec.tempContent, rec.mergedContent, rec.status, rec.conflictSummary, rec.actorId,
      rec.createdAt, rec.resolvedAt,
    );
    return rec;
  }
  get(id: string): HandoverRecord | null {
    const r = this.db.prepare(`SELECT * FROM handovers WHERE id=?`).get(id) as any;
    return r ? toHandover(r) : null;
  }
  list(filter: { projectId?: string; ticketId?: string; status?: string } = {}): HandoverRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.projectId !== undefined) { clauses.push("project_id=?"); params.push(filter.projectId); }
    if (filter.ticketId !== undefined) { clauses.push("ticket_id=?"); params.push(filter.ticketId); }
    if (filter.status !== undefined) { clauses.push("status=?"); params.push(filter.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM handovers ${where} ORDER BY created_at ASC`).all(...params) as any[]).map(toHandover);
  }
  update(id: string, patch: Partial<Pick<HandoverRecord, "status" | "mergedContent" | "conflictSummary" | "resolvedAt" | "handoverRef">>): HandoverRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: HandoverRecord = { ...cur, ...patch };
    this.db.prepare(
      `UPDATE handovers SET status=?, merged_content=?, conflict_summary=?, resolved_at=?, handover_ref=? WHERE id=?`,
    ).run(next.status, next.mergedContent, next.conflictSummary, next.resolvedAt, next.handoverRef, id);
    return this.get(id);
  }
  listResolvedBefore(before: number): HandoverRecord[] {
    return (this.db.prepare(
      `SELECT * FROM handovers WHERE resolved_at IS NOT NULL AND resolved_at < ? ORDER BY resolved_at ASC`,
    ).all(before) as any[]).map(toHandover);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM handovers WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export class PromptsRepository {
  constructor(private db: SqliteDb) {}
  create(input: { title: string; content: string; actorId?: string }): SavedPromptRecord {
    const ts = now();
    const rec: SavedPromptRecord = {
      id: uid(), actorId: input.actorId ?? DEFAULT_ACTOR, title: input.title, content: input.content,
      createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(`INSERT INTO prompts (id,actor_id,title,content,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.title, rec.content, rec.createdAt, rec.updatedAt);
    return rec;
  }
  list(): SavedPromptRecord[] {
    return (this.db.prepare(`SELECT * FROM prompts ORDER BY updated_at DESC`).all() as any[]).map(toPrompt);
  }
  get(id: string): SavedPromptRecord | null {
    const r = this.db.prepare(`SELECT * FROM prompts WHERE id=?`).get(id) as any;
    return r ? toPrompt(r) : null;
  }
  patch(id: string, input: PatchPromptInput): SavedPromptRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: SavedPromptRecord = {
      ...cur,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      updatedAt: now(),
    };
    this.db.prepare(`UPDATE prompts SET title=?, content=?, updated_at=? WHERE id=?`)
      .run(next.title, next.content, next.updatedAt, id);
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM prompts WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export class ThreadAttachmentsRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    threadId: string;
    actorId?: string;
    name: string;
    mimeType: string;
    size: number;
    kind: "image" | "file";
    storageName: string;
  }): AttachmentRecord {
    const ts = now();
    const id = uid();
    this.db.prepare(
      `INSERT INTO thread_attachments (id,thread_id,actor_id,name,mime_type,size,kind,storage_name,created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(id, input.threadId, input.actorId ?? DEFAULT_ACTOR, input.name, input.mimeType, input.size, input.kind, input.storageName, ts);
    return this.get(id)!;
  }
  get(id: string): AttachmentRecord | null {
    const r = this.db.prepare(`SELECT * FROM thread_attachments WHERE id=?`).get(id) as any;
    return r ? toAttachment(r) : null;
  }
  storageName(id: string): string | null {
    const r = this.db.prepare(`SELECT storage_name FROM thread_attachments WHERE id=?`).get(id) as any;
    return r ? String(r.storage_name) : null;
  }
  listByThread(threadId: string): AttachmentRecord[] {
    return (this.db.prepare(`SELECT * FROM thread_attachments WHERE thread_id=? ORDER BY created_at ASC`).all(threadId) as any[]).map(toAttachment);
  }
  delete(id: string): AttachmentRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    this.db.prepare(`DELETE FROM thread_attachments WHERE id=?`).run(id);
    return cur;
  }
}

export class ThreadQueueRepository {
  constructor(private db: SqliteDb) {}
  enqueue(input: { threadId: string; actorId?: string; text: string; attachmentIds?: string[] }): QueuedMessageRecord {
    const ts = now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT COALESCE(MAX(position),0) AS m FROM thread_queue WHERE thread_id=?`).get(input.threadId) as any;
      const position = Number(row.m) + 1;
      const rec: QueuedMessageRecord = {
        id: uid(), threadId: input.threadId, actorId: input.actorId ?? DEFAULT_ACTOR,
        text: input.text, attachmentIds: input.attachmentIds ?? [], position, createdAt: ts,
      };
      this.db.prepare(
        `INSERT INTO thread_queue (id,thread_id,actor_id,text,attachment_ids_json,position,created_at) VALUES (?,?,?,?,?,?,?)`,
      ).run(rec.id, rec.threadId, rec.actorId, rec.text, JSON.stringify(rec.attachmentIds), rec.position, rec.createdAt);
      this.db.exec("COMMIT");
      return rec;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  listByThread(threadId: string): QueuedMessageRecord[] {
    return (this.db.prepare(`SELECT * FROM thread_queue WHERE thread_id=? ORDER BY position ASC`).all(threadId) as any[]).map(toQueuedMessage);
  }
  get(id: string): QueuedMessageRecord | null {
    const r = this.db.prepare(`SELECT * FROM thread_queue WHERE id=?`).get(id) as any;
    return r ? toQueuedMessage(r) : null;
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM thread_queue WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export class McpServersRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    id?: string;
    actorId?: string;
    name: string;
    transport: McpTransport;
    command?: string | null;
    args?: string[];
    url?: string | null;
    envNames?: string[];
    enabled?: boolean;
    scope?: McpScope;
    projectId?: string | null;
    builtinId?: string | null;
    headerNames?: string[];
    oauthClientId?: string | null;
    oauthScopes?: string[];
    oauthAuthUrl?: string | null;
    oauthTokenUrl?: string | null;
    oauthConnected?: boolean;
    allowedTools?: string[] | null;
    deniedTools?: string[];
  }): McpServerRecord {
    const ts = now();
    const id = input.id ?? uid();
    const args = input.args ?? [];
    const envNames = [...new Set((input.envNames ?? []).map((n) => n.trim()).filter(Boolean))];
    const headerNames = [...new Set((input.headerNames ?? []).map((n) => n.trim()).filter(Boolean))];
    const oauthScopes = [...new Set((input.oauthScopes ?? []).map((n) => n.trim()).filter(Boolean))];
    const deniedTools = [...new Set((input.deniedTools ?? []).map((n) => n.trim()).filter(Boolean))];
    const allowedTools =
      input.allowedTools === undefined || input.allowedTools === null
        ? null
        : [...new Set(input.allowedTools.map((n) => n.trim()).filter(Boolean))];
    const scope: McpScope = input.scope ?? (input.projectId ? "project" : "global");
    this.db.prepare(
      `INSERT INTO mcp_servers (id,actor_id,name,transport,command,args_json,url,env_names_json,enabled,scope,project_id,builtin_id,header_names_json,oauth_client_id,oauth_scopes_json,oauth_auth_url,oauth_token_url,oauth_connected,allowed_tools_json,denied_tools_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.actorId ?? DEFAULT_ACTOR,
      input.name,
      input.transport,
      input.command ?? null,
      JSON.stringify(args),
      input.url ?? null,
      JSON.stringify(envNames),
      input.enabled === false ? 0 : 1,
      scope,
      scope === "project" ? (input.projectId ?? null) : null,
      input.builtinId ?? null,
      JSON.stringify(headerNames),
      input.oauthClientId ?? null,
      JSON.stringify(oauthScopes),
      input.oauthAuthUrl ?? null,
      input.oauthTokenUrl ?? null,
      input.oauthConnected ? 1 : 0,
      allowedTools === null ? null : JSON.stringify(allowedTools),
      JSON.stringify(deniedTools),
      ts,
      ts,
    );
    return this.get(id)!;
  }
  get(id: string): McpServerRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_servers WHERE id=?`).get(id) as any;
    return r ? toMcpServer(r) : null;
  }
  getByName(name: string): McpServerRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_servers WHERE name=?`).get(name) as any;
    return r ? toMcpServer(r) : null;
  }
  getByBuiltinId(builtinId: string): McpServerRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_servers WHERE builtin_id=?`).get(builtinId) as any;
    return r ? toMcpServer(r) : null;
  }
  list(projectId?: string | null): McpServerRecord[] {
    if (projectId) {
      return (
        this.db.prepare(
          `SELECT * FROM mcp_servers WHERE scope='global' OR (scope='project' AND project_id=?) ORDER BY (builtin_id IS NULL), name ASC`,
        ).all(projectId) as any[]
      ).map(toMcpServer);
    }
    return (
      this.db.prepare(
        `SELECT * FROM mcp_servers ORDER BY (builtin_id IS NULL), name ASC`,
      ).all() as any[]
    ).map(toMcpServer);
  }
  patch(
    id: string,
    input: {
      name?: string;
      transport?: McpTransport;
      command?: string | null;
      args?: string[];
      url?: string | null;
      envNames?: string[];
      enabled?: boolean;
      scope?: McpScope;
      projectId?: string | null;
      headerNames?: string[];
      oauthClientId?: string | null;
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
    },
  ): McpServerRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const nextScope: McpScope = input.scope ?? cur.scope;
    const nextProjectId = nextScope === "project" ? (input.projectId !== undefined ? input.projectId : cur.projectId) : null;
    const nextEnvNames =
      input.envNames !== undefined
        ? [...new Set(input.envNames.map((n) => n.trim()).filter(Boolean))]
        : cur.envNames;
    const nextHeaderNames =
      input.headerNames !== undefined
        ? [...new Set(input.headerNames.map((n) => n.trim()).filter(Boolean))]
        : cur.headerNames;
    const nextOauthScopes =
      input.oauthScopes !== undefined
        ? [...new Set(input.oauthScopes.map((n) => n.trim()).filter(Boolean))]
        : cur.oauthScopes;
    const nextDeniedTools =
      input.deniedTools !== undefined
        ? [...new Set(input.deniedTools.map((n) => n.trim()).filter(Boolean))]
        : cur.deniedTools;
    const nextAllowedTools =
      input.allowedTools !== undefined
        ? input.allowedTools === null
          ? null
          : [...new Set(input.allowedTools.map((n) => n.trim()).filter(Boolean))]
        : cur.allowedTools;
    const next: McpServerRecord = {
      ...cur,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.transport !== undefined ? { transport: input.transport } : {}),
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      envNames: nextEnvNames,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      scope: nextScope,
      projectId: nextProjectId,
      headerNames: nextHeaderNames,
      ...(input.oauthClientId !== undefined ? { oauthClientId: input.oauthClientId } : {}),
      oauthScopes: nextOauthScopes,
      ...(input.oauthAuthUrl !== undefined ? { oauthAuthUrl: input.oauthAuthUrl } : {}),
      ...(input.oauthTokenUrl !== undefined ? { oauthTokenUrl: input.oauthTokenUrl } : {}),
      ...(input.oauthConnected !== undefined ? { oauthConnected: input.oauthConnected } : {}),
      ...(input.oauthIssuer !== undefined ? { oauthIssuer: input.oauthIssuer } : {}),
      ...(input.oauthRegistrationUrl !== undefined ? { oauthRegistrationUrl: input.oauthRegistrationUrl } : {}),
      ...(input.oauthRevocationUrl !== undefined ? { oauthRevocationUrl: input.oauthRevocationUrl } : {}),
      ...(input.oauthResourceUrl !== undefined ? { oauthResourceUrl: input.oauthResourceUrl } : {}),
      ...(input.oauthLastError !== undefined ? { oauthLastError: input.oauthLastError } : {}),
      ...(input.oauthLastTestedAt !== undefined ? { oauthLastTestedAt: input.oauthLastTestedAt } : {}),
      ...(input.lastToolCount !== undefined ? { lastToolCount: input.lastToolCount } : {}),
      allowedTools: nextAllowedTools,
      deniedTools: nextDeniedTools,
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE mcp_servers
       SET name=?, transport=?, command=?, args_json=?, url=?, env_names_json=?, enabled=?, scope=?, project_id=?,
           header_names_json=?, oauth_client_id=?, oauth_scopes_json=?, oauth_auth_url=?, oauth_token_url=?,
           oauth_connected=?, oauth_issuer=?, oauth_registration_url=?, oauth_revocation_url=?, oauth_resource_url=?,
           oauth_last_error=?, oauth_last_tested_at=?, last_tool_count=?,
           allowed_tools_json=?, denied_tools_json=?, updated_at=?
       WHERE id=?`,
    ).run(
      next.name,
      next.transport,
      next.command,
      JSON.stringify(next.args),
      next.url,
      JSON.stringify(next.envNames),
      next.enabled ? 1 : 0,
      next.scope,
      next.projectId,
      JSON.stringify(next.headerNames),
      next.oauthClientId,
      JSON.stringify(next.oauthScopes),
      next.oauthAuthUrl,
      next.oauthTokenUrl,
      next.oauthConnected ? 1 : 0,
      next.oauthIssuer,
      next.oauthRegistrationUrl,
      next.oauthRevocationUrl,
      next.oauthResourceUrl,
      next.oauthLastError,
      next.oauthLastTestedAt,
      next.lastToolCount,
      next.allowedTools === null ? null : JSON.stringify(next.allowedTools),
      JSON.stringify(next.deniedTools),
      next.updatedAt,
      id,
    );
    return this.get(id);
  }
  upsertBuiltin(input: {
    builtinId: string;
    name: string;
    command: string;
    args: string[];
    enabled: boolean;
  }): McpServerRecord {
    const existing = this.getByBuiltinId(input.builtinId);
    if (existing) {
      return this.patch(existing.id, {
        command: input.command,
        args: input.args,
        enabled: input.enabled,
      })!;
    }
    return this.create({
      id: `builtin:${input.builtinId}`,
      name: input.name,
      transport: "stdio",
      command: input.command,
      args: input.args,
      envNames: [],
      enabled: input.enabled,
      scope: "global",
      projectId: null,
      builtinId: input.builtinId,
    });
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM mcp_servers WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export class ProjectMemoriesRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    scope?: MemoryScope;
    projectId?: string | null;
    title: string;
    summary: string;
    body: string;
    tags?: string[];
    sourceThreadId?: string | null;
  }): ProjectMemoryRecord {
    const ts = now();
    const id = uid();
    const scope: MemoryScope = input.scope ?? (input.projectId ? "project" : "global");
    const tags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))];
    this.db.prepare(
      `INSERT INTO project_memories (id,actor_id,scope,project_id,title,summary,body,tags_json,source_thread_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.actorId ?? DEFAULT_ACTOR,
      scope,
      scope === "project" ? (input.projectId ?? null) : null,
      input.title,
      input.summary,
      input.body,
      JSON.stringify(tags),
      input.sourceThreadId ?? null,
      ts,
      ts,
    );
    return this.get(id)!;
  }
  get(id: string): ProjectMemoryRecord | null {
    const r = this.db.prepare(`SELECT * FROM project_memories WHERE id=?`).get(id) as any;
    return r ? toProjectMemory(r) : null;
  }
  list(filter: { projectId?: string | null; q?: string; limit?: number } = {}): ProjectMemoryRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.projectId) {
      clauses.push("(scope='global' OR (scope='project' AND project_id=?))");
      params.push(filter.projectId);
    }
    const q = filter.q?.trim();
    if (q) {
      const like = `%${q}%`;
      clauses.push("(title LIKE ? OR summary LIKE ? OR body LIKE ? OR tags_json LIKE ?)");
      params.push(like, like, like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 50)));
    params.push(limit);
    return (
      this.db.prepare(
        `SELECT * FROM project_memories ${where} ORDER BY updated_at DESC LIMIT ?`,
      ).all(...params) as any[]
    ).map(toProjectMemory);
  }
  patch(
    id: string,
    input: {
      scope?: MemoryScope;
      projectId?: string | null;
      title?: string;
      summary?: string;
      body?: string;
      tags?: string[];
    },
  ): ProjectMemoryRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const nextScope: MemoryScope = input.scope ?? cur.scope;
    const nextProjectId =
      nextScope === "project" ? (input.projectId !== undefined ? input.projectId : cur.projectId) : null;
    const nextTags =
      input.tags !== undefined
        ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]
        : cur.tags;
    const next: ProjectMemoryRecord = {
      ...cur,
      scope: nextScope,
      projectId: nextProjectId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      tags: nextTags,
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE project_memories SET scope=?, project_id=?, title=?, summary=?, body=?, tags_json=?, updated_at=? WHERE id=?`,
    ).run(
      next.scope,
      next.projectId,
      next.title,
      next.summary,
      next.body,
      JSON.stringify(next.tags),
      next.updatedAt,
      id,
    );
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM project_memories WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

// ---- Phase T4-T7 repositories ----

function toSecretRequest(r: any): SecretRequestRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    threadId: r.thread_id ?? null,
    label: r.label,
    reason: r.reason,
    envName: r.env_name ?? null,
    targetScope: (["mcp_env", "mcp_header", "global", "database", "project"].includes(r.target_scope)
      ? r.target_scope
      : "global") as SecretTargetScope,
    targetId: r.target_id ?? null,
    status: (r.status === "fulfilled" || r.status === "cancelled" ? r.status : "pending") as SecretRequestStatus,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? null,
  };
}

export class SecretRequestsRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    threadId?: string | null;
    label: string;
    reason: string;
    envName?: string | null;
    targetScope: SecretTargetScope;
    targetId?: string | null;
  }): SecretRequestRecord {
    const ts = now();
    const id = uid();
    const rec: SecretRequestRecord = {
      id,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      threadId: input.threadId ?? null,
      label: input.label,
      reason: input.reason,
      envName: input.envName ?? null,
      targetScope: input.targetScope,
      targetId: input.targetId ?? null,
      status: "pending",
      createdAt: ts,
      resolvedAt: null,
    };
    this.db.prepare(
      `INSERT INTO secret_requests (id,actor_id,thread_id,label,reason,env_name,target_scope,target_id,status,created_at,resolved_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      rec.id, rec.actorId, rec.threadId, rec.label, rec.reason, rec.envName,
      rec.targetScope, rec.targetId, rec.status, rec.createdAt, rec.resolvedAt,
    );
    return rec;
  }
  get(id: string): SecretRequestRecord | null {
    const r = this.db.prepare(`SELECT * FROM secret_requests WHERE id=?`).get(id) as any;
    return r ? toSecretRequest(r) : null;
  }
  list(filter: { status?: string; limit?: number } = {}): SecretRequestRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.status) {
      clauses.push(`status=?`);
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 200)));
    params.push(limit);
    return (
      this.db.prepare(`SELECT * FROM secret_requests ${where} ORDER BY created_at DESC LIMIT ?`).all(...params) as any[]
    ).map(toSecretRequest);
  }
  resolve(id: string, status: "fulfilled" | "cancelled", resolvedAt = now()): SecretRequestRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    this.db.prepare(`UPDATE secret_requests SET status=?, resolved_at=? WHERE id=?`).run(status, resolvedAt, id);
    return this.get(id);
  }
}

function toSshHost(r: any): SshHostRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    label: r.label,
    alias: r.alias ?? null,
    hostname: r.hostname,
    user: r.user ?? null,
    port: Number(r.port ?? 22),
    identityNote: r.identity_note ?? null,
    remoteRuntimeDir: r.remote_runtime_dir ?? null,
    enabled: Number(r.enabled ?? 1) !== 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class SshHostsRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    label: string;
    alias?: string | null;
    hostname: string;
    user?: string | null;
    port?: number;
    identityNote?: string | null;
    remoteRuntimeDir?: string | null;
    enabled?: boolean;
  }): SshHostRecord {
    const ts = now();
    const id = uid();
    const rec: SshHostRecord = {
      id,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      label: input.label,
      alias: input.alias ?? null,
      hostname: input.hostname,
      user: input.user ?? null,
      port: input.port ?? 22,
      identityNote: input.identityNote ?? null,
      remoteRuntimeDir: input.remoteRuntimeDir ?? null,
      enabled: input.enabled ?? true,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db.prepare(
      `INSERT INTO ssh_hosts (id,actor_id,label,alias,hostname,user,port,identity_note,remote_runtime_dir,enabled,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      rec.id, rec.actorId, rec.label, rec.alias, rec.hostname, rec.user, rec.port,
      rec.identityNote, rec.remoteRuntimeDir, rec.enabled ? 1 : 0, rec.createdAt, rec.updatedAt,
    );
    return rec;
  }
  get(id: string): SshHostRecord | null {
    const r = this.db.prepare(`SELECT * FROM ssh_hosts WHERE id=?`).get(id) as any;
    return r ? toSshHost(r) : null;
  }
  list(): SshHostRecord[] {
    return (this.db.prepare(`SELECT * FROM ssh_hosts ORDER BY created_at ASC`).all() as any[]).map(toSshHost);
  }
  patch(
    id: string,
    input: {
      label?: string;
      alias?: string | null;
      hostname?: string;
      user?: string | null;
      port?: number;
      identityNote?: string | null;
      remoteRuntimeDir?: string | null;
      enabled?: boolean;
    },
  ): SshHostRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: SshHostRecord = {
      ...cur,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.alias !== undefined ? { alias: input.alias } : {}),
      ...(input.hostname !== undefined ? { hostname: input.hostname } : {}),
      ...(input.user !== undefined ? { user: input.user } : {}),
      ...(input.port !== undefined ? { port: input.port } : {}),
      ...(input.identityNote !== undefined ? { identityNote: input.identityNote } : {}),
      ...(input.remoteRuntimeDir !== undefined ? { remoteRuntimeDir: input.remoteRuntimeDir } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE ssh_hosts SET label=?, alias=?, hostname=?, user=?, port=?, identity_note=?, remote_runtime_dir=?, enabled=?, updated_at=? WHERE id=?`,
    ).run(
      next.label, next.alias, next.hostname, next.user, next.port, next.identityNote,
      next.remoteRuntimeDir, next.enabled ? 1 : 0, next.updatedAt, id,
    );
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM ssh_hosts WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

function toDbConnection(r: any): DbConnectionRecord {
  const engine: DbConnectionEngine = r.engine === "postgres" || r.engine === "mysql" ? r.engine : "sqlite";
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    label: r.label,
    engine,
    host: r.host ?? null,
    port: r.port === null || r.port === undefined ? null : Number(r.port),
    databaseName: r.database_name ?? null,
    filePath: r.file_path ?? null,
    sslMode: r.ssl_mode ?? null,
    hasSecret: Number(r.has_secret ?? 0) !== 0,
    readOnly: true,
    enabled: Number(r.enabled ?? 1) !== 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class DbConnectionsRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    projectId?: string | null;
    label: string;
    engine: DbConnectionEngine;
    host?: string | null;
    port?: number | null;
    databaseName?: string | null;
    filePath?: string | null;
    sslMode?: string | null;
    hasSecret?: boolean;
    enabled?: boolean;
  }): DbConnectionRecord {
    const ts = now();
    const id = uid();
    this.db.prepare(
      `INSERT INTO db_connections (id,actor_id,project_id,label,engine,host,port,database_name,file_path,ssl_mode,has_secret,read_only,enabled,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`,
    ).run(
      id,
      input.actorId ?? DEFAULT_ACTOR,
      input.projectId ?? null,
      input.label,
      input.engine,
      input.host ?? null,
      input.port ?? null,
      input.databaseName ?? null,
      input.filePath ?? null,
      input.sslMode ?? null,
      input.hasSecret ? 1 : 0,
      input.enabled === false ? 0 : 1,
      ts,
      ts,
    );
    return this.get(id)!;
  }
  get(id: string): DbConnectionRecord | null {
    const r = this.db.prepare(`SELECT * FROM db_connections WHERE id=?`).get(id) as any;
    return r ? toDbConnection(r) : null;
  }
  list(projectId?: string | null): DbConnectionRecord[] {
    if (projectId !== undefined) {
      if (projectId === null) {
        return (this.db.prepare(`SELECT * FROM db_connections WHERE project_id IS NULL ORDER BY created_at ASC`).all() as any[]).map(toDbConnection);
      }
      return (
        this.db.prepare(`SELECT * FROM db_connections WHERE project_id=? ORDER BY created_at ASC`).all(projectId) as any[]
      ).map(toDbConnection);
    }
    return (this.db.prepare(`SELECT * FROM db_connections ORDER BY created_at ASC`).all() as any[]).map(toDbConnection);
  }
  patch(
    id: string,
    input: {
      projectId?: string | null;
      label?: string;
      engine?: DbConnectionEngine;
      host?: string | null;
      port?: number | null;
      databaseName?: string | null;
      filePath?: string | null;
      sslMode?: string | null;
      hasSecret?: boolean;
      enabled?: boolean;
    },
  ): DbConnectionRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: DbConnectionRecord = {
      ...cur,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.engine !== undefined ? { engine: input.engine } : {}),
      ...(input.host !== undefined ? { host: input.host } : {}),
      ...(input.port !== undefined ? { port: input.port } : {}),
      ...(input.databaseName !== undefined ? { databaseName: input.databaseName } : {}),
      ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
      ...(input.sslMode !== undefined ? { sslMode: input.sslMode } : {}),
      ...(input.hasSecret !== undefined ? { hasSecret: input.hasSecret } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE db_connections SET project_id=?, label=?, engine=?, host=?, port=?, database_name=?, file_path=?, ssl_mode=?, has_secret=?, read_only=1, enabled=?, updated_at=? WHERE id=?`,
    ).run(
      next.projectId, next.label, next.engine, next.host, next.port, next.databaseName,
      next.filePath, next.sslMode, next.hasSecret ? 1 : 0, next.enabled ? 1 : 0, next.updatedAt, id,
    );
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM db_connections WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

function toServiceInstance(r: any): ServiceInstanceRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    name: r.name,
    command: r.command,
    args: parseJsonArray<string>(r.args_json),
    cwd: r.cwd ?? null,
    port: r.port === null || r.port === undefined ? null : Number(r.port),
    autoRestart: Number(r.auto_restart ?? 0) !== 0,
    status: (r.status === "running" || r.status === "errored" ? r.status : "stopped") as ServiceStatus,
    pid: r.pid === null || r.pid === undefined ? null : Number(r.pid),
    lastExitCode: r.last_exit_code === null || r.last_exit_code === undefined ? null : Number(r.last_exit_code),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class ServiceInstancesRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    projectId?: string | null;
    name: string;
    command: string;
    args?: string[];
    cwd?: string | null;
    port?: number | null;
    autoRestart?: boolean;
    status?: ServiceStatus;
    pid?: number | null;
    lastExitCode?: number | null;
  }): ServiceInstanceRecord {
    const ts = now();
    const id = uid();
    this.db.prepare(
      `INSERT INTO service_instances (id,actor_id,project_id,name,command,args_json,cwd,port,auto_restart,status,pid,last_exit_code,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.actorId ?? DEFAULT_ACTOR,
      input.projectId ?? null,
      input.name,
      input.command,
      JSON.stringify(input.args ?? []),
      input.cwd ?? null,
      input.port ?? null,
      input.autoRestart ? 1 : 0,
      input.status ?? "stopped",
      input.pid ?? null,
      input.lastExitCode ?? null,
      ts,
      ts,
    );
    return this.get(id)!;
  }
  get(id: string): ServiceInstanceRecord | null {
    const r = this.db.prepare(`SELECT * FROM service_instances WHERE id=?`).get(id) as any;
    return r ? toServiceInstance(r) : null;
  }
  list(): ServiceInstanceRecord[] {
    return (this.db.prepare(`SELECT * FROM service_instances ORDER BY created_at ASC`).all() as any[]).map(toServiceInstance);
  }
  patch(
    id: string,
    input: {
      projectId?: string | null;
      name?: string;
      command?: string;
      args?: string[];
      cwd?: string | null;
      port?: number | null;
      autoRestart?: boolean;
      status?: ServiceStatus;
      pid?: number | null;
      lastExitCode?: number | null;
    },
  ): ServiceInstanceRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: ServiceInstanceRecord = {
      ...cur,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.port !== undefined ? { port: input.port } : {}),
      ...(input.autoRestart !== undefined ? { autoRestart: input.autoRestart } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.pid !== undefined ? { pid: input.pid } : {}),
      ...(input.lastExitCode !== undefined ? { lastExitCode: input.lastExitCode } : {}),
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE service_instances SET project_id=?, name=?, command=?, args_json=?, cwd=?, port=?, auto_restart=?, status=?, pid=?, last_exit_code=?, updated_at=? WHERE id=?`,
    ).run(
      next.projectId, next.name, next.command, JSON.stringify(next.args), next.cwd, next.port,
      next.autoRestart ? 1 : 0, next.status, next.pid, next.lastExitCode, next.updatedAt, id,
    );
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM service_instances WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

function toScheduledTask(r: any): ScheduledTaskRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    threadId: r.thread_id ?? null,
    name: r.name,
    prompt: r.prompt,
    cronExpression: r.cron_expression ?? null,
    runAt: r.run_at === null || r.run_at === undefined ? null : Number(r.run_at),
    enabled: Number(r.enabled ?? 1) !== 0,
    lastRunAt: r.last_run_at === null || r.last_run_at === undefined ? null : Number(r.last_run_at),
    lastStatus: (r.last_status === "ok" || r.last_status === "error" ? r.last_status : null) as ScheduledTaskStatus | null,
    lastError: r.last_error ?? null,
    nextRunAt: r.next_run_at === null || r.next_run_at === undefined ? null : Number(r.next_run_at),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class ScheduledTasksRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    actorId?: string;
    projectId?: string | null;
    threadId?: string | null;
    name: string;
    prompt: string;
    cronExpression?: string | null;
    runAt?: number | null;
    enabled?: boolean;
    lastRunAt?: number | null;
    lastStatus?: ScheduledTaskStatus | null;
    lastError?: string | null;
    nextRunAt?: number | null;
  }): ScheduledTaskRecord {
    const ts = now();
    const id = uid();
    this.db.prepare(
      `INSERT INTO scheduled_tasks (id,actor_id,project_id,thread_id,name,prompt,cron_expression,run_at,enabled,last_run_at,last_status,last_error,next_run_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.actorId ?? DEFAULT_ACTOR,
      input.projectId ?? null,
      input.threadId ?? null,
      input.name,
      input.prompt,
      input.cronExpression ?? null,
      input.runAt ?? null,
      input.enabled === false ? 0 : 1,
      input.lastRunAt ?? null,
      input.lastStatus ?? null,
      input.lastError ?? null,
      input.nextRunAt ?? null,
      ts,
      ts,
    );
    return this.get(id)!;
  }
  get(id: string): ScheduledTaskRecord | null {
    const r = this.db.prepare(`SELECT * FROM scheduled_tasks WHERE id=?`).get(id) as any;
    return r ? toScheduledTask(r) : null;
  }
  list(filter: { enabled?: boolean } = {}): ScheduledTaskRecord[] {
    const rows = filter.enabled === undefined
      ? this.db.prepare(`SELECT * FROM scheduled_tasks ORDER BY created_at ASC`).all()
      : this.db.prepare(`SELECT * FROM scheduled_tasks WHERE enabled=? ORDER BY created_at ASC`).all(filter.enabled ? 1 : 0);
    return (rows as any[]).map(toScheduledTask);
  }
  patch(
    id: string,
    input: {
      projectId?: string | null;
      threadId?: string | null;
      name?: string;
      prompt?: string;
      cronExpression?: string | null;
      runAt?: number | null;
      enabled?: boolean;
      lastRunAt?: number | null;
      lastStatus?: ScheduledTaskStatus | null;
      lastError?: string | null;
      nextRunAt?: number | null;
    },
  ): ScheduledTaskRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: ScheduledTaskRecord = {
      ...cur,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
      ...(input.cronExpression !== undefined ? { cronExpression: input.cronExpression } : {}),
      ...(input.runAt !== undefined ? { runAt: input.runAt } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.lastRunAt !== undefined ? { lastRunAt: input.lastRunAt } : {}),
      ...(input.lastStatus !== undefined ? { lastStatus: input.lastStatus } : {}),
      ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
      ...(input.nextRunAt !== undefined ? { nextRunAt: input.nextRunAt } : {}),
      updatedAt: now(),
    };
    this.db.prepare(
      `UPDATE scheduled_tasks SET project_id=?, thread_id=?, name=?, prompt=?, cron_expression=?, run_at=?, enabled=?, last_run_at=?, last_status=?, last_error=?, next_run_at=?, updated_at=? WHERE id=?`,
    ).run(
      next.projectId, next.threadId, next.name, next.prompt, next.cronExpression, next.runAt,
      next.enabled ? 1 : 0, next.lastRunAt, next.lastStatus, next.lastError, next.nextRunAt,
      next.updatedAt, id,
    );
    return this.get(id);
  }
  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM scheduled_tasks WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

function toAuditEvent(r: any): AuditEventRecord {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(r.meta_json ?? "{}"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      meta = parsed as Record<string, unknown>;
    }
  } catch {
    meta = {};
  }
  const outcome: AuditOutcome = r.outcome === "denied" || r.outcome === "error" ? r.outcome : "ok";
  return {
    id: r.id,
    actorId: r.actor_id,
    action: r.action,
    targetType: r.target_type ?? null,
    targetId: r.target_id ?? null,
    outcome,
    meta,
    createdAt: r.created_at,
  };
}

/** Append-only redacted security/ops audit trail. */
export class AuditEventsRepository {
  constructor(private db: SqliteDb) {}
  append(input: {
    actorId?: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    outcome?: AuditOutcome;
    meta?: Record<string, unknown>;
  }): AuditEventRecord {
    const ts = now();
    const rec: AuditEventRecord = {
      id: uid(),
      actorId: input.actorId ?? DEFAULT_ACTOR,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      outcome: input.outcome ?? "ok",
      meta: input.meta ?? {},
      createdAt: ts,
    };
    this.db.prepare(
      `INSERT INTO audit_events (id,actor_id,action,target_type,target_id,outcome,meta_json,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      rec.id,
      rec.actorId,
      rec.action,
      rec.targetType,
      rec.targetId,
      rec.outcome,
      JSON.stringify(rec.meta),
      rec.createdAt,
    );
    return rec;
  }
  get(id: string): AuditEventRecord | null {
    const r = this.db.prepare(`SELECT * FROM audit_events WHERE id=?`).get(id) as any;
    return r ? toAuditEvent(r) : null;
  }
  list(
    filter: {
      action?: string;
      outcome?: AuditOutcome;
      limit?: number;
      beforeCreatedAt?: number;
    } = {},
  ): AuditEventRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.action) {
      clauses.push(`action=?`);
      params.push(filter.action);
    }
    if (filter.outcome) {
      clauses.push(`outcome=?`);
      params.push(filter.outcome);
    }
    if (typeof filter.beforeCreatedAt === "number" && Number.isFinite(filter.beforeCreatedAt)) {
      clauses.push(`created_at < ?`);
      params.push(Math.floor(filter.beforeCreatedAt));
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 100)));
    params.push(limit);
    return (
      this.db
        .prepare(`SELECT * FROM audit_events ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...params) as any[]
    ).map(toAuditEvent);
  }
  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM audit_events`).get() as { c?: unknown } | undefined;
    return Number(row?.c ?? 0);
  }
  prune(opts: { maxRows?: number; maxAgeDays?: number; now?: number } = {}): number {
    const ts = opts.now ?? now();
    let deleted = 0;
    if (typeof opts.maxAgeDays === "number" && Number.isFinite(opts.maxAgeDays) && opts.maxAgeDays >= 0) {
      const cutoff = ts - Math.floor(opts.maxAgeDays * 86_400_000);
      deleted += Number(this.db.prepare(`DELETE FROM audit_events WHERE created_at < ?`).run(cutoff).changes ?? 0);
    }
    if (typeof opts.maxRows === "number" && Number.isFinite(opts.maxRows) && opts.maxRows >= 0) {
      const keep = Math.floor(opts.maxRows);
      deleted += Number(
        this.db
          .prepare(
            `DELETE FROM audit_events
             WHERE id NOT IN (
               SELECT id FROM audit_events ORDER BY created_at DESC, id DESC LIMIT ?
             )`,
          )
          .run(keep).changes ?? 0,
      );
    }
    return deleted;
  }
}

function toWaitlistSignup(r: any): WaitlistSignupRecord {
  return {
    id: r.id,
    email: r.email,
    source: r.source,
    createdAt: r.created_at,
  };
}

/** Landing-page waitlist signups keyed by normalized lowercase email. */
export class WaitlistRepository {
  constructor(private db: SqliteDb) {}
  add(input: { email: string; source?: string }): { record: WaitlistSignupRecord; duplicate: boolean } {
    const email = input.email.trim().toLowerCase();
    const existing = this.getByEmail(email);
    if (existing) return { record: existing, duplicate: true };
    const rec: WaitlistSignupRecord = {
      id: uid(),
      email,
      source: input.source?.trim() || "web",
      createdAt: now(),
    };
    try {
      this.db
        .prepare(`INSERT INTO waitlist_signups (id,email,source,created_at) VALUES (?,?,?,?)`)
        .run(rec.id, rec.email, rec.source, rec.createdAt);
    } catch (e) {
      const raced = this.getByEmail(email);
      if (raced) return { record: raced, duplicate: true };
      throw e;
    }
    return { record: rec, duplicate: false };
  }
  getByEmail(email: string): WaitlistSignupRecord | null {
    const r = this.db
      .prepare(`SELECT * FROM waitlist_signups WHERE email=?`)
      .get(email.trim().toLowerCase()) as any;
    return r ? toWaitlistSignup(r) : null;
  }
  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM waitlist_signups`).get() as { c?: unknown } | undefined;
    return Number(row?.c ?? 0);
  }
  list(opts: { limit?: number } = {}): WaitlistSignupRecord[] {
    const limit = Math.min(500, Math.max(1, Math.floor(opts.limit ?? 100)));
    return (
      this.db
        .prepare(`SELECT * FROM waitlist_signups ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(limit) as any[]
    ).map(toWaitlistSignup);
  }
}

// ---- Phase T9 repositories ----

function toMeshSettings(r: any): MeshSettingsRecord {
  return {
    id: r.id,
    mode: r.mode as MeshMode,
    headscaleSubmode: r.headscale_submode as HeadscaleSubmode,
    loginServerUrl: r.login_server_url ?? null,
    baseDomain: r.base_domain ?? null,
    embeddedDerpEnabled: Number(r.embedded_derp_enabled ?? 0) !== 0,
    derpPort: Number(r.derp_port ?? 3478),
    exposeMcp: Number(r.expose_mcp ?? 0) !== 0,
    updatedAt: Number(r.updated_at ?? 0),
  };
}

const DEFAULT_MESH_SETTINGS: MeshSettingsRecord = {
  id: "default",
  mode: "local_only",
  headscaleSubmode: "managed",
  loginServerUrl: null,
  baseDomain: null,
  embeddedDerpEnabled: false,
  derpPort: 3478,
  exposeMcp: false,
  updatedAt: 0,
};

export interface MeshSettingsUpsertInput {
  mode: MeshMode;
  headscaleSubmode?: HeadscaleSubmode;
  loginServerUrl?: string | null;
  baseDomain?: string | null;
  embeddedDerpEnabled?: boolean;
  derpPort?: number;
  exposeMcp?: boolean;
}

/** Single-row mesh configuration (`id = "default"`), with defaults synthesized. */
export class MeshSettingsRepository {
  constructor(private db: SqliteDb) {}
  get(id = "default"): MeshSettingsRecord {
    const r = this.db.prepare(`SELECT * FROM mesh_settings WHERE id=?`).get(id) as any;
    return r ? toMeshSettings(r) : { ...DEFAULT_MESH_SETTINGS, id };
  }
  upsert(input: MeshSettingsUpsertInput, id = "default"): MeshSettingsRecord {
    const existing = this.get(id);
    const ts = now();
    const next: MeshSettingsRecord = {
      id,
      mode: input.mode,
      headscaleSubmode: input.headscaleSubmode ?? existing.headscaleSubmode,
      loginServerUrl:
        input.loginServerUrl !== undefined ? input.loginServerUrl || null : existing.loginServerUrl,
      baseDomain: input.baseDomain !== undefined ? input.baseDomain || null : existing.baseDomain,
      embeddedDerpEnabled:
        input.embeddedDerpEnabled !== undefined
          ? input.embeddedDerpEnabled
          : existing.embeddedDerpEnabled,
      derpPort: input.derpPort ?? existing.derpPort,
      exposeMcp: input.exposeMcp !== undefined ? input.exposeMcp : existing.exposeMcp,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO mesh_settings
          (id, mode, headscale_submode, login_server_url, base_domain, embedded_derp_enabled, derp_port, expose_mcp, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           mode=excluded.mode,
           headscale_submode=excluded.headscale_submode,
           login_server_url=excluded.login_server_url,
           base_domain=excluded.base_domain,
           embedded_derp_enabled=excluded.embedded_derp_enabled,
           derp_port=excluded.derp_port,
           expose_mcp=excluded.expose_mcp,
           updated_at=excluded.updated_at`,
      )
      .run(
        next.id,
        next.mode,
        next.headscaleSubmode,
        next.loginServerUrl,
        next.baseDomain,
        next.embeddedDerpEnabled ? 1 : 0,
        next.derpPort,
        next.exposeMcp ? 1 : 0,
        next.updatedAt,
      );
    return next;
  }
}

function toMeshNode(r: any): MeshNodeRecord {
  return {
    id: r.id,
    nodeKey: r.node_key,
    name: r.name,
    dnsName: r.dns_name ?? null,
    ips: parseJsonArray<string>(r.ips_json),
    userLabel: r.user_label ?? null,
    online: Number(r.online ?? 0) !== 0,
    lastSeenAt: r.last_seen_at ?? null,
    syncedAt: Number(r.synced_at ?? 0),
  };
}

export interface MeshNodeSyncInput {
  nodeKey: string;
  name: string;
  dnsName?: string | null;
  ips?: string[];
  userLabel?: string | null;
  online?: boolean;
  lastSeenAt?: number | null;
}

/** Cached Headscale/Tailscale node inventory (replaced on sync). */
export class MeshNodesRepository {
  constructor(private db: SqliteDb) {}
  list(): MeshNodeRecord[] {
    return (this.db.prepare(`SELECT * FROM mesh_nodes ORDER BY name ASC, id ASC`).all() as any[]).map(
      toMeshNode,
    );
  }
  get(id: string): MeshNodeRecord | null {
    const r = this.db.prepare(`SELECT * FROM mesh_nodes WHERE id=?`).get(id) as any;
    return r ? toMeshNode(r) : null;
  }
  getByNodeKey(nodeKey: string): MeshNodeRecord | null {
    const r = this.db.prepare(`SELECT * FROM mesh_nodes WHERE node_key=?`).get(nodeKey) as any;
    return r ? toMeshNode(r) : null;
  }
  replaceAll(nodes: readonly MeshNodeSyncInput[], syncedAt = now()): MeshNodeRecord[] {
    const stmt = this.db.prepare(
      `INSERT INTO mesh_nodes
        (id, node_key, name, dns_name, ips_json, user_label, online, last_seen_at, synced_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`DELETE FROM mesh_nodes`).run();
      for (const node of nodes) {
        stmt.run(
          uid(),
          node.nodeKey,
          node.name,
          node.dnsName ?? null,
          JSON.stringify(node.ips ?? []),
          node.userLabel ?? null,
          node.online ? 1 : 0,
          node.lastSeenAt ?? null,
          syncedAt,
        );
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.list();
  }
}

function toMcpOauthClient(r: any): McpOauthClientRecord {
  return {
    id: r.id,
    name: r.name,
    redirectUris: parseJsonArray<string>(r.redirect_uris_json),
    scopes: parseJsonArray<string>(r.scopes_json),
    createdAt: Number(r.created_at),
    revokedAt: r.revoked_at ?? null,
  };
}

export class McpOauthClientsRepository {
  constructor(private db: SqliteDb) {}
  create(input: { name: string; redirectUris: string[]; scopes?: string[] }): McpOauthClientRecord {
    const rec: McpOauthClientRecord = {
      id: uid(),
      name: input.name,
      redirectUris: [...input.redirectUris],
      scopes: [...(input.scopes ?? [])],
      createdAt: now(),
      revokedAt: null,
    };
    this.db
      .prepare(
        `INSERT INTO mcp_oauth_clients (id, name, redirect_uris_json, scopes_json, created_at, revoked_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.name,
        JSON.stringify(rec.redirectUris),
        JSON.stringify(rec.scopes),
        rec.createdAt,
        null,
      );
    return rec;
  }
  get(id: string): McpOauthClientRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_oauth_clients WHERE id=?`).get(id) as any;
    return r ? toMcpOauthClient(r) : null;
  }
  list(): McpOauthClientRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM mcp_oauth_clients ORDER BY created_at DESC, id DESC`)
        .all() as any[]
    ).map(toMcpOauthClient);
  }
  revoke(id: string): McpOauthClientRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.revokedAt === null) {
      this.db.prepare(`UPDATE mcp_oauth_clients SET revoked_at=? WHERE id=?`).run(now(), id);
    }
    return this.get(id);
  }
}

function toMcpOauthToken(r: any): McpOauthTokenRecord {
  return {
    id: r.id,
    clientId: r.client_id,
    tokenHash: r.token_hash,
    kind: r.kind as McpOauthTokenKind,
    scopes: parseJsonArray<string>(r.scopes_json),
    expiresAt: Number(r.expires_at),
    revokedAt: r.revoked_at ?? null,
    createdAt: Number(r.created_at),
  };
}

export class McpOauthTokensRepository {
  constructor(private db: SqliteDb) {}
  create(input: {
    clientId: string;
    tokenHash: string;
    kind: McpOauthTokenKind;
    scopes: string[];
    expiresAt: number;
  }): McpOauthTokenRecord {
    const rec: McpOauthTokenRecord = {
      id: uid(),
      clientId: input.clientId,
      tokenHash: input.tokenHash,
      kind: input.kind,
      scopes: [...input.scopes],
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: now(),
    };
    this.db
      .prepare(
        `INSERT INTO mcp_oauth_tokens
          (id, client_id, token_hash, kind, scopes_json, expires_at, revoked_at, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.clientId,
        rec.tokenHash,
        rec.kind,
        JSON.stringify(rec.scopes),
        rec.expiresAt,
        null,
        rec.createdAt,
      );
    return rec;
  }
  get(id: string): McpOauthTokenRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_oauth_tokens WHERE id=?`).get(id) as any;
    return r ? toMcpOauthToken(r) : null;
  }
  getByHash(tokenHash: string): McpOauthTokenRecord | null {
    const r = this.db.prepare(`SELECT * FROM mcp_oauth_tokens WHERE token_hash=?`).get(tokenHash) as any;
    return r ? toMcpOauthToken(r) : null;
  }
  listByClient(clientId: string): McpOauthTokenRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM mcp_oauth_tokens WHERE client_id=? ORDER BY created_at DESC, id DESC`)
        .all(clientId) as any[]
    ).map(toMcpOauthToken);
  }
  revoke(id: string): boolean {
    const res = this.db
      .prepare(`UPDATE mcp_oauth_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL`)
      .run(now(), id);
    return Number(res.changes ?? 0) > 0;
  }
  revokeByHash(tokenHash: string): boolean {
    const res = this.db
      .prepare(`UPDATE mcp_oauth_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL`)
      .run(now(), tokenHash);
    return Number(res.changes ?? 0) > 0;
  }
  revokeByClient(clientId: string): number {
    const res = this.db
      .prepare(`UPDATE mcp_oauth_tokens SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL`)
      .run(now(), clientId);
    return Number(res.changes ?? 0);
  }
}

function toPrWatch(r: any): PrWatchRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    threadId: r.thread_id,
    projectId: r.project_id ?? null,
    repository: r.repository,
    prNumber: Number(r.pr_number),
    url: r.url,
    untilState: r.until_state as PrWatchUntilState,
    status: r.status as PrWatchStatus,
    lastChecksState: r.last_checks_state ?? null,
    lastReviewCount: Number(r.last_review_count ?? 0),
    lastCommentCount: Number(r.last_comment_count ?? 0),
    lastMergeable: r.last_mergeable ?? null,
    lastPrState: r.last_pr_state ?? null,
    lastCheckedAt: r.last_checked_at ?? null,
    pollIntervalMs: Number(r.poll_interval_ms ?? 60000),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export interface PrWatchPatch {
  status?: PrWatchStatus;
  untilState?: PrWatchUntilState;
  lastChecksState?: string | null;
  lastReviewCount?: number;
  lastCommentCount?: number;
  lastMergeable?: string | null;
  lastPrState?: string | null;
  lastCheckedAt?: number | null;
  pollIntervalMs?: number;
}

export class PrWatchesRepository {
  constructor(private db: SqliteDb) {}
  create(actorId: string, input: CreatePrWatchInput): PrWatchRecord {
    const ts = now();
    const repository = input.repository;
    const rec: PrWatchRecord = {
      id: uid(),
      actorId,
      threadId: input.threadId,
      projectId: input.projectId ?? null,
      repository,
      prNumber: input.prNumber,
      url: `https://github.com/${repository}/pull/${input.prNumber}`,
      untilState: input.untilState ?? "checks",
      status: "watching",
      lastChecksState: null,
      lastReviewCount: 0,
      lastCommentCount: 0,
      lastMergeable: null,
      lastPrState: null,
      lastCheckedAt: null,
      pollIntervalMs: input.pollIntervalMs ?? 60_000,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO pr_watches
          (id, actor_id, thread_id, project_id, repository, pr_number, url, until_state, status,
           last_checks_state, last_review_count, last_comment_count, last_mergeable, last_pr_state,
           last_checked_at, poll_interval_ms, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.actorId,
        rec.threadId,
        rec.projectId,
        rec.repository,
        rec.prNumber,
        rec.url,
        rec.untilState,
        rec.status,
        rec.lastChecksState,
        rec.lastReviewCount,
        rec.lastCommentCount,
        rec.lastMergeable,
        rec.lastPrState,
        rec.lastCheckedAt,
        rec.pollIntervalMs,
        rec.createdAt,
        rec.updatedAt,
      );
    return rec;
  }
  get(id: string): PrWatchRecord | null {
    const r = this.db.prepare(`SELECT * FROM pr_watches WHERE id=?`).get(id) as any;
    return r ? toPrWatch(r) : null;
  }
  findByThreadPr(threadId: string, repository: string, prNumber: number): PrWatchRecord | null {
    const r = this.db
      .prepare(`SELECT * FROM pr_watches WHERE thread_id=? AND repository=? AND pr_number=?`)
      .get(threadId, repository, prNumber) as any;
    return r ? toPrWatch(r) : null;
  }
  list(filter: { threadId?: string; status?: PrWatchStatus; limit?: number } = {}): PrWatchRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.threadId) {
      clauses.push(`thread_id=?`);
      params.push(filter.threadId);
    }
    if (filter.status) {
      clauses.push(`status=?`);
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 200)));
    params.push(limit);
    return (
      this.db
        .prepare(`SELECT * FROM pr_watches ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...params) as any[]
    ).map(toPrWatch);
  }
  listActive(): PrWatchRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM pr_watches WHERE status='watching' ORDER BY created_at ASC, id ASC`)
        .all() as any[]
    ).map(toPrWatch);
  }
  patch(id: string, patch: PrWatchPatch): PrWatchRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const next: PrWatchRecord = {
      ...existing,
      status: patch.status ?? existing.status,
      untilState: patch.untilState ?? existing.untilState,
      lastChecksState:
        patch.lastChecksState !== undefined ? patch.lastChecksState : existing.lastChecksState,
      lastReviewCount: patch.lastReviewCount ?? existing.lastReviewCount,
      lastCommentCount: patch.lastCommentCount ?? existing.lastCommentCount,
      lastMergeable: patch.lastMergeable !== undefined ? patch.lastMergeable : existing.lastMergeable,
      lastPrState: patch.lastPrState !== undefined ? patch.lastPrState : existing.lastPrState,
      lastCheckedAt: patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : existing.lastCheckedAt,
      pollIntervalMs: patch.pollIntervalMs ?? existing.pollIntervalMs,
      updatedAt: now(),
    };
    this.db
      .prepare(
        `UPDATE pr_watches SET
           status=?, until_state=?, last_checks_state=?, last_review_count=?, last_comment_count=?,
           last_mergeable=?, last_pr_state=?, last_checked_at=?, poll_interval_ms=?, updated_at=?
         WHERE id=?`,
      )
      .run(
        next.status,
        next.untilState,
        next.lastChecksState,
        next.lastReviewCount,
        next.lastCommentCount,
        next.lastMergeable,
        next.lastPrState,
        next.lastCheckedAt,
        next.pollIntervalMs,
        next.updatedAt,
        id,
      );
    return next;
  }
  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM pr_watches WHERE id=?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }
}

function toInstalledPlugin(r: any): InstalledPluginRecord {
  return {
    id: r.id,
    name: r.name,
    version: r.version,
    sourceType: r.source_type as PluginSourceType,
    sourceRef: r.source_ref,
    installPath: r.install_path,
    manifest: parseJsonObject(r.manifest_json),
    trustLevel: r.trust_level as PluginTrustLevel,
    permissions: parseJsonArray<string>(r.permissions_json),
    enabled: Number(r.enabled ?? 0) !== 0,
    approved: Number(r.approved ?? 0) !== 0,
    installedAt: Number(r.installed_at),
    updatedAt: Number(r.updated_at),
  };
}

export interface InstalledPluginCreateInput {
  id?: string;
  name: string;
  version: string;
  sourceType: PluginSourceType;
  sourceRef: string;
  installPath: string;
  manifest: Record<string, unknown>;
  trustLevel: PluginTrustLevel;
  permissions: string[];
  enabled?: boolean;
  approved?: boolean;
}

export class InstalledPluginsRepository {
  constructor(private db: SqliteDb) {}
  create(input: InstalledPluginCreateInput): InstalledPluginRecord {
    const ts = now();
    const rec: InstalledPluginRecord = {
      id: input.id ?? uid(),
      name: input.name,
      version: input.version,
      sourceType: input.sourceType,
      sourceRef: input.sourceRef,
      installPath: input.installPath,
      manifest: { ...input.manifest },
      trustLevel: input.trustLevel,
      permissions: [...input.permissions],
      enabled: input.enabled ?? true,
      approved: input.approved ?? false,
      installedAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO installed_plugins
          (id, name, version, source_type, source_ref, install_path, manifest_json, trust_level,
           permissions_json, enabled, approved, installed_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.name,
        rec.version,
        rec.sourceType,
        rec.sourceRef,
        rec.installPath,
        JSON.stringify(rec.manifest),
        rec.trustLevel,
        JSON.stringify(rec.permissions),
        rec.enabled ? 1 : 0,
        rec.approved ? 1 : 0,
        rec.installedAt,
        rec.updatedAt,
      );
    return rec;
  }
  get(id: string): InstalledPluginRecord | null {
    const r = this.db.prepare(`SELECT * FROM installed_plugins WHERE id=?`).get(id) as any;
    return r ? toInstalledPlugin(r) : null;
  }
  list(): InstalledPluginRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM installed_plugins ORDER BY installed_at DESC, id DESC`)
        .all() as any[]
    ).map(toInstalledPlugin);
  }
  patch(
    id: string,
    patch: { enabled?: boolean; approved?: boolean; manifest?: Record<string, unknown>; trustLevel?: PluginTrustLevel },
  ): InstalledPluginRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const next: InstalledPluginRecord = {
      ...existing,
      enabled: patch.enabled ?? existing.enabled,
      approved: patch.approved ?? existing.approved,
      manifest: patch.manifest ?? existing.manifest,
      trustLevel: patch.trustLevel ?? existing.trustLevel,
      updatedAt: now(),
    };
    this.db
      .prepare(
        `UPDATE installed_plugins SET manifest_json=?, trust_level=?, enabled=?, approved=?, updated_at=? WHERE id=?`,
      )
      .run(
        JSON.stringify(next.manifest),
        next.trustLevel,
        next.enabled ? 1 : 0,
        next.approved ? 1 : 0,
        next.updatedAt,
        id,
      );
    return next;
  }
  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM installed_plugins WHERE id=?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }
}

function toPluginMarketplace(r: any): PluginMarketplaceRecord {
  return {
    id: r.id,
    name: r.name,
    indexUrl: r.index_url,
    enabled: Number(r.enabled ?? 0) !== 0,
    lastSyncedAt: r.last_synced_at ?? null,
    createdAt: Number(r.created_at),
  };
}

export class PluginMarketplacesRepository {
  constructor(private db: SqliteDb) {}
  create(input: CreatePluginMarketplaceInput & { name?: string }): PluginMarketplaceRecord {
    const rec: PluginMarketplaceRecord = {
      id: uid(),
      name: input.name?.trim() || input.indexUrl,
      indexUrl: input.indexUrl,
      enabled: true,
      lastSyncedAt: null,
      createdAt: now(),
    };
    this.db
      .prepare(
        `INSERT INTO plugin_marketplaces (id, name, index_url, enabled, last_synced_at, created_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(rec.id, rec.name, rec.indexUrl, 1, null, rec.createdAt);
    return rec;
  }
  get(id: string): PluginMarketplaceRecord | null {
    const r = this.db.prepare(`SELECT * FROM plugin_marketplaces WHERE id=?`).get(id) as any;
    return r ? toPluginMarketplace(r) : null;
  }
  getByIndexUrl(indexUrl: string): PluginMarketplaceRecord | null {
    const r = this.db.prepare(`SELECT * FROM plugin_marketplaces WHERE index_url=?`).get(indexUrl) as any;
    return r ? toPluginMarketplace(r) : null;
  }
  list(): PluginMarketplaceRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM plugin_marketplaces ORDER BY created_at DESC, id DESC`)
        .all() as any[]
    ).map(toPluginMarketplace);
  }
  markSynced(id: string, syncedAt = now()): PluginMarketplaceRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    this.db.prepare(`UPDATE plugin_marketplaces SET last_synced_at=? WHERE id=?`).run(syncedAt, id);
    return this.get(id);
  }
  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM plugin_marketplaces WHERE id=?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }
}

function toThreadMcpOverride(r: any): ThreadMcpOverrideRecord {
  return {
    threadId: r.thread_id,
    serverId: r.server_id,
    enabled: r.enabled === null || r.enabled === undefined ? null : Number(r.enabled) !== 0,
    allowedTools:
      r.allowed_tools_json === null || r.allowed_tools_json === undefined
        ? null
        : parseJsonArray<string>(r.allowed_tools_json),
    deniedTools:
      r.denied_tools_json === null || r.denied_tools_json === undefined
        ? null
        : parseJsonArray<string>(r.denied_tools_json),
    updatedAt: Number(r.updated_at),
  };
}

export class ThreadMcpOverridesRepository {
  constructor(private db: SqliteDb) {}
  listByThread(threadId: string): ThreadMcpOverrideRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM thread_mcp_overrides WHERE thread_id=? ORDER BY server_id ASC`)
        .all(threadId) as any[]
    ).map(toThreadMcpOverride);
  }
  get(threadId: string, serverId: string): ThreadMcpOverrideRecord | null {
    const r = this.db
      .prepare(`SELECT * FROM thread_mcp_overrides WHERE thread_id=? AND server_id=?`)
      .get(threadId, serverId) as any;
    return r ? toThreadMcpOverride(r) : null;
  }
  upsert(
    threadId: string,
    serverId: string,
    input: PutThreadMcpOverrideInput,
  ): ThreadMcpOverrideRecord {
    const existing = this.get(threadId, serverId);
    const next: ThreadMcpOverrideRecord = {
      threadId,
      serverId,
      enabled: input.enabled === undefined ? (existing?.enabled ?? null) : input.enabled,
      allowedTools:
        input.allowedTools === undefined ? (existing?.allowedTools ?? null) : input.allowedTools,
      deniedTools:
        input.deniedTools === undefined ? (existing?.deniedTools ?? null) : input.deniedTools,
      updatedAt: now(),
    };
    this.db
      .prepare(
        `INSERT INTO thread_mcp_overrides
          (thread_id, server_id, enabled, allowed_tools_json, denied_tools_json, updated_at)
         VALUES (?,?,?,?,?,?)
         ON CONFLICT(thread_id, server_id) DO UPDATE SET
           enabled=excluded.enabled,
           allowed_tools_json=excluded.allowed_tools_json,
           denied_tools_json=excluded.denied_tools_json,
           updated_at=excluded.updated_at`,
      )
      .run(
        next.threadId,
        next.serverId,
        next.enabled === null ? null : next.enabled ? 1 : 0,
        next.allowedTools === null ? null : JSON.stringify(next.allowedTools),
        next.deniedTools === null ? null : JSON.stringify(next.deniedTools),
        next.updatedAt,
      );
    return next;
  }
  delete(threadId: string, serverId: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM thread_mcp_overrides WHERE thread_id=? AND server_id=?`)
      .run(threadId, serverId);
    return Number(res.changes ?? 0) > 0;
  }
}

function toApiCollection(r: any): ApiCollectionRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    name: r.name,
    description: r.description ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export class ApiCollectionsRepository {
  constructor(private db: SqliteDb) {}
  create(actorId: string, input: CreateApiCollectionInput): ApiCollectionRecord {
    const ts = now();
    const rec: ApiCollectionRecord = {
      id: uid(),
      actorId,
      projectId: input.projectId ?? null,
      name: input.name,
      description: input.description ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO api_collections (id, actor_id, project_id, name, description, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(rec.id, rec.actorId, rec.projectId, rec.name, rec.description, rec.createdAt, rec.updatedAt);
    return rec;
  }
  get(id: string): ApiCollectionRecord | null {
    const r = this.db.prepare(`SELECT * FROM api_collections WHERE id=?`).get(id) as any;
    return r ? toApiCollection(r) : null;
  }
  list(filter: { projectId?: string | null } = {}): ApiCollectionRecord[] {
    if (filter.projectId !== undefined) {
      if (filter.projectId === null) {
        return (
          this.db
            .prepare(`SELECT * FROM api_collections WHERE project_id IS NULL ORDER BY created_at DESC, id DESC`)
            .all() as any[]
        ).map(toApiCollection);
      }
      return (
        this.db
          .prepare(
            `SELECT * FROM api_collections WHERE project_id=? OR project_id IS NULL ORDER BY created_at DESC, id DESC`,
          )
          .all(filter.projectId) as any[]
      ).map(toApiCollection);
    }
    return (
      this.db
        .prepare(`SELECT * FROM api_collections ORDER BY created_at DESC, id DESC`)
        .all() as any[]
    ).map(toApiCollection);
  }
  patch(id: string, input: PatchApiCollectionInput): ApiCollectionRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const next: ApiCollectionRecord = {
      ...existing,
      name: input.name ?? existing.name,
      description: input.description !== undefined ? input.description : existing.description,
      updatedAt: now(),
    };
    this.db
      .prepare(`UPDATE api_collections SET name=?, description=?, updated_at=? WHERE id=?`)
      .run(next.name, next.description, next.updatedAt, id);
    return next;
  }
  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM api_collections WHERE id=?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }
}

function toApiRequest(r: any): ApiRequestRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    collectionId: r.collection_id ?? null,
    name: r.name,
    method: r.method,
    url: r.url,
    headers: parseJsonArray<ApiRequestHeader>(r.headers_json),
    body: r.body ?? null,
    lastStatus: r.last_status ?? null,
    lastLatencyMs: r.last_latency_ms ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export class ApiRequestsRepository {
  constructor(private db: SqliteDb) {}
  create(actorId: string, input: CreateApiRequestInput): ApiRequestRecord {
    const ts = now();
    const rec: ApiRequestRecord = {
      id: uid(),
      actorId,
      projectId: input.projectId ?? null,
      collectionId: input.collectionId ?? null,
      name: input.name,
      method: input.method ?? "GET",
      url: input.url,
      headers: input.headers ? [...input.headers] : [],
      body: input.body ?? null,
      lastStatus: null,
      lastLatencyMs: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO api_requests
          (id, actor_id, project_id, collection_id, name, method, url, headers_json, body,
           last_status, last_latency_ms, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.actorId,
        rec.projectId,
        rec.collectionId,
        rec.name,
        rec.method,
        rec.url,
        JSON.stringify(rec.headers),
        rec.body,
        null,
        null,
        rec.createdAt,
        rec.updatedAt,
      );
    return rec;
  }
  get(id: string): ApiRequestRecord | null {
    const r = this.db.prepare(`SELECT * FROM api_requests WHERE id=?`).get(id) as any;
    return r ? toApiRequest(r) : null;
  }
  list(
    filter: { projectId?: string; collectionId?: string; limit?: number } = {},
  ): ApiRequestRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.projectId) {
      clauses.push(`project_id=?`);
      params.push(filter.projectId);
    }
    if (filter.collectionId) {
      clauses.push(`collection_id=?`);
      params.push(filter.collectionId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 200)));
    params.push(limit);
    return (
      this.db
        .prepare(`SELECT * FROM api_requests ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`)
        .all(...params) as any[]
    ).map(toApiRequest);
  }
  patch(id: string, input: PatchApiRequestInput): ApiRequestRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const next: ApiRequestRecord = {
      ...existing,
      projectId: input.projectId !== undefined ? input.projectId : existing.projectId,
      collectionId: input.collectionId !== undefined ? input.collectionId : existing.collectionId,
      name: input.name ?? existing.name,
      method: input.method ?? existing.method,
      url: input.url ?? existing.url,
      headers: input.headers ? [...input.headers] : existing.headers,
      body: input.body !== undefined ? input.body : existing.body,
      updatedAt: now(),
    };
    this.db
      .prepare(
        `UPDATE api_requests SET project_id=?, collection_id=?, name=?, method=?, url=?,
           headers_json=?, body=?, updated_at=? WHERE id=?`,
      )
      .run(
        next.projectId,
        next.collectionId,
        next.name,
        next.method,
        next.url,
        JSON.stringify(next.headers),
        next.body,
        next.updatedAt,
        id,
      );
    return next;
  }
  recordRun(id: string, result: { status: number; latencyMs: number }): ApiRequestRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const ts = now();
    this.db
      .prepare(`UPDATE api_requests SET last_status=?, last_latency_ms=?, updated_at=? WHERE id=?`)
      .run(Math.floor(result.status), Math.max(0, Math.floor(result.latencyMs)), ts, id);
    return { ...existing, lastStatus: Math.floor(result.status), lastLatencyMs: Math.max(0, Math.floor(result.latencyMs)), updatedAt: ts };
  }
  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM api_requests WHERE id=?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }
}

function toTestRun(r: any): TestRunRecord {
  return {
    id: r.id,
    projectId: r.project_id ?? null,
    threadId: r.thread_id ?? null,
    kind: r.kind as TestRunKind,
    status: r.status as TestRunStatus,
    summary: parseJsonObject(r.summary_json),
    artifactIds: parseJsonArray<string>(r.artifact_ids_json),
    durationMs: Number(r.duration_ms ?? 0),
    createdAt: Number(r.created_at),
  };
}

export interface TestRunCreateInput {
  projectId?: string | null;
  threadId?: string | null;
  kind: TestRunKind;
  status: TestRunStatus;
  summary?: Record<string, unknown>;
  artifactIds?: string[];
  durationMs?: number;
  createdAt?: number;
}

export class TestRunsRepository {
  constructor(private db: SqliteDb) {}
  create(input: TestRunCreateInput): TestRunRecord {
    const rec: TestRunRecord = {
      id: uid(),
      projectId: input.projectId ?? null,
      threadId: input.threadId ?? null,
      kind: input.kind,
      status: input.status,
      summary: { ...(input.summary ?? {}) },
      artifactIds: [...(input.artifactIds ?? [])],
      durationMs: Math.max(0, Math.floor(input.durationMs ?? 0)),
      createdAt: input.createdAt ?? now(),
    };
    this.db
      .prepare(
        `INSERT INTO test_runs
          (id, project_id, thread_id, kind, status, summary_json, artifact_ids_json, duration_ms, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.projectId,
        rec.threadId,
        rec.kind,
        rec.status,
        JSON.stringify(rec.summary),
        JSON.stringify(rec.artifactIds),
        rec.durationMs,
        rec.createdAt,
      );
    return rec;
  }
  get(id: string): TestRunRecord | null {
    const r = this.db.prepare(`SELECT * FROM test_runs WHERE id=?`).get(id) as any;
    return r ? toTestRun(r) : null;
  }
  list(
    filter: { projectId?: string; kind?: TestRunKind; threadId?: string; limit?: number } = {},
  ): TestRunRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.projectId) {
      clauses.push(`project_id=?`);
      params.push(filter.projectId);
    }
    if (filter.kind) {
      clauses.push(`kind=?`);
      params.push(filter.kind);
    }
    if (filter.threadId) {
      clauses.push(`thread_id=?`);
      params.push(filter.threadId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Math.floor(filter.limit ?? 50)));
    params.push(limit);
    return (
      this.db
        .prepare(`SELECT * FROM test_runs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...params) as any[]
    ).map(toTestRun);
  }
}

export class ThreadSettingsRepository {
  private static readonly SINGLETON_ID = "default";
  constructor(private db: SqliteDb) {}
  get(): ThreadSettings {
    const row = this.db
      .prepare(`SELECT config_json FROM thread_settings WHERE id=?`)
      .get(ThreadSettingsRepository.SINGLETON_ID) as { config_json: string } | undefined;
    if (!row) return defaultThreadSettings();
    try {
      const parsed = ThreadSettingsSchema.safeParse(JSON.parse(row.config_json));
      return parsed.success ? parsed.data : defaultThreadSettings();
    } catch {
      return defaultThreadSettings();
    }
  }
  put(next: ThreadSettings): ThreadSettings {
    const validated = ThreadSettingsSchema.parse(next);
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO thread_settings (id, config_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`,
      )
      .run(ThreadSettingsRepository.SINGLETON_ID, JSON.stringify(validated), ts);
    return validated;
  }
}

export interface StoredHarnessUpdateNotice {
  harnessId: string;
  latestVersion: string | null;
  message: string;
  source: "cli" | "session";
  detectedAt: number;
  updatedAt: number;
}

function toHarnessUpdateNotice(row: {
  harness_id: string;
  latest_version: string | null;
  message: string;
  source: string;
  detected_at: number;
  updated_at: number;
}): StoredHarnessUpdateNotice {
  return {
    harnessId: row.harness_id,
    latestVersion: row.latest_version ?? null,
    message: row.message,
    source: row.source === "session" ? "session" : "cli",
    detectedAt: Number(row.detected_at),
    updatedAt: Number(row.updated_at),
  };
}

export class HarnessUpdateNoticesRepository {
  constructor(private db: SqliteDb) {}
  list(): StoredHarnessUpdateNotice[] {
    const rows = this.db
      .prepare(`SELECT harness_id, latest_version, message, source, detected_at, updated_at FROM harness_update_notices ORDER BY harness_id ASC`)
      .all() as Array<{
      harness_id: string;
      latest_version: string | null;
      message: string;
      source: string;
      detected_at: number;
      updated_at: number;
    }>;
    return rows.map(toHarnessUpdateNotice);
  }
  get(harnessId: string): StoredHarnessUpdateNotice | null {
    const row = this.db
      .prepare(`SELECT harness_id, latest_version, message, source, detected_at, updated_at FROM harness_update_notices WHERE harness_id=?`)
      .get(harnessId) as {
      harness_id: string;
      latest_version: string | null;
      message: string;
      source: string;
      detected_at: number;
      updated_at: number;
    } | undefined;
    return row ? toHarnessUpdateNotice(row) : null;
  }
  upsert(input: {
    harnessId: string;
    latestVersion: string | null;
    message: string;
    source: "cli" | "session";
    detectedAt: number;
  }): StoredHarnessUpdateNotice {
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO harness_update_notices (harness_id, latest_version, message, source, detected_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(harness_id) DO UPDATE SET
           latest_version=excluded.latest_version,
           message=excluded.message,
           source=excluded.source,
           detected_at=excluded.detected_at,
           updated_at=excluded.updated_at`,
      )
      .run(input.harnessId, input.latestVersion, input.message, input.source, input.detectedAt, ts);
    return {
      harnessId: input.harnessId,
      latestVersion: input.latestVersion,
      message: input.message,
      source: input.source,
      detectedAt: input.detectedAt,
      updatedAt: ts,
    };
  }
  clear(harnessId: string): void {
    this.db.prepare(`DELETE FROM harness_update_notices WHERE harness_id=?`).run(harnessId);
  }
}

export class TimeSettingsRepository {
  private static readonly SINGLETON_ID = "default";
  constructor(private db: SqliteDb) {}
  get(): TimeSettings {
    const row = this.db
      .prepare(`SELECT config_json FROM time_settings WHERE id=?`)
      .get(TimeSettingsRepository.SINGLETON_ID) as { config_json: string } | undefined;
    if (!row) return defaultTimeSettings();
    try {
      const parsed = TimeSettingsSchema.safeParse(JSON.parse(row.config_json));
      return parsed.success ? parsed.data : defaultTimeSettings();
    } catch {
      return defaultTimeSettings();
    }
  }
  put(next: TimeSettings): TimeSettings {
    const validated = TimeSettingsSchema.parse(next);
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO time_settings (id, config_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`,
      )
      .run(TimeSettingsRepository.SINGLETON_ID, JSON.stringify(validated), ts);
    return validated;
  }
}

function toCalendarEvent(r: any): CalendarEventRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    threadId: r.thread_id ?? null,
    scheduledTaskId: r.scheduled_task_id ?? null,
    title: r.title,
    description: r.description ?? "",
    startAt: Number(r.start_at),
    endAt: Number(r.end_at),
    allDay: Number(r.all_day) === 1,
    timezone: r.timezone,
    colorToken: r.color_token as CalendarColorToken,
    reminderMinutes: r.reminder_minutes === null || r.reminder_minutes === undefined ? null : Number(r.reminder_minutes),
    status: r.status as CalendarEventStatus,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export interface CalendarEventsFilter {
  from?: number;
  to?: number;
  projectId?: string | null;
  threadId?: string | null;
  status?: CalendarEventStatus;
}

/** Calendar events over epoch-ms UTC ranges (`list` keeps chronological order). */
export class CalendarEventsRepository {
  constructor(private db: SqliteDb) {}

  list(filter: CalendarEventsFilter = {}): CalendarEventRecord[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.from !== undefined) {
      where.push("end_at >= ?");
      params.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push("start_at <= ?");
      params.push(filter.to);
    }
    if (filter.projectId !== undefined) {
      where.push("project_id IS ?");
      params.push(filter.projectId);
    }
    if (filter.threadId !== undefined) {
      where.push("thread_id IS ?");
      params.push(filter.threadId);
    }
    if (filter.status !== undefined) {
      where.push("status = ?");
      params.push(filter.status);
    }
    const sql = `SELECT * FROM calendar_events${where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY start_at ASC, id ASC`;
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map(toCalendarEvent);
  }

  get(id: string): CalendarEventRecord | null {
    const r = this.db.prepare(`SELECT * FROM calendar_events WHERE id=?`).get(id) as any;
    return r ? toCalendarEvent(r) : null;
  }

  create(input: CreateCalendarEventInput & { scheduledTaskId?: string | null }): CalendarEventRecord {
    const ts = now();
    const id = uid();
    this.db
      .prepare(
        `INSERT INTO calendar_events (id,actor_id,project_id,thread_id,scheduled_task_id,title,description,start_at,end_at,all_day,timezone,color_token,reminder_minutes,status,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.actorId ?? DEFAULT_ACTOR,
        input.projectId ?? null,
        input.threadId ?? null,
        input.scheduledTaskId ?? null,
        input.title,
        input.description ?? "",
        input.startAt,
        input.endAt,
        input.allDay === true ? 1 : 0,
        input.timezone ?? "UTC",
        input.colorToken ?? "primary",
        input.reminderMinutes ?? null,
        "scheduled",
        ts,
        ts,
      );
    return this.get(id)!;
  }

  patch(id: string, input: PatchCalendarEventInput): CalendarEventRecord | null {
    const cur = this.get(id);
    if (!cur) return null;
    const next: CalendarEventRecord = {
      ...cur,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
      ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
      ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      ...(input.colorToken !== undefined ? { colorToken: input.colorToken } : {}),
      ...(input.reminderMinutes !== undefined ? { reminderMinutes: input.reminderMinutes } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      updatedAt: now(),
    };
    this.db
      .prepare(
        `UPDATE calendar_events SET project_id=?, thread_id=?, title=?, description=?, start_at=?, end_at=?, all_day=?, timezone=?, color_token=?, reminder_minutes=?, status=?, updated_at=? WHERE id=?`,
      )
      .run(
        next.projectId,
        next.threadId,
        next.title,
        next.description,
        next.startAt,
        next.endAt,
        next.allDay ? 1 : 0,
        next.timezone,
        next.colorToken,
        next.reminderMinutes,
        next.status,
        next.updatedAt,
        id,
      );
    return this.get(id);
  }

  delete(id: string): boolean {
    const r = this.db.prepare(`DELETE FROM calendar_events WHERE id=?`).run(id);
    return Number(r.changes) > 0;
  }
}

export interface Repositories {
  projects: ProjectsRepository;
  profiles: ProfilesRepository;
  threads: ThreadsRepository;
  threadEvents: ThreadEventsRepository;
  threadSessions: ThreadSessionsRepository;
  threadSettings: ThreadSettingsRepository;
  timeSettings: TimeSettingsRepository;
  calendarEvents: CalendarEventsRepository;
  harnessUpdateNotices: HarnessUpdateNoticesRepository;
  browserRecipes: BrowserRecipesRepository;
  notes: NotesRepository;
  tickets: TicketsRepository;
  ticketSteps: TicketStepsRepository;
  fileLocks: FileLocksRepository;
  handovers: HandoversRepository;
  prompts: PromptsRepository;
  threadAttachments: ThreadAttachmentsRepository;
  threadQueue: ThreadQueueRepository;
  mcpServers: McpServersRepository;
  projectMemories: ProjectMemoriesRepository;
  sshHosts: SshHostsRepository;
  dbConnections: DbConnectionsRepository;
  serviceInstances: ServiceInstancesRepository;
  scheduledTasks: ScheduledTasksRepository;
  secretRequests: SecretRequestsRepository;
  auditEvents: AuditEventsRepository;
  waitlist: WaitlistRepository;
  meshSettings: MeshSettingsRepository;
  meshNodes: MeshNodesRepository;
  mcpOauthClients: McpOauthClientsRepository;
  mcpOauthTokens: McpOauthTokensRepository;
  prWatches: PrWatchesRepository;
  installedPlugins: InstalledPluginsRepository;
  pluginMarketplaces: PluginMarketplacesRepository;
  threadMcpOverrides: ThreadMcpOverridesRepository;
  apiCollections: ApiCollectionsRepository;
  apiRequests: ApiRequestsRepository;
  testRuns: TestRunsRepository;
  healthMonitors: HealthMonitorsRepository;
  pairedDevices: PairedDevicesRepository;
  pairingTokens: PairingTokensRepository;
  pushSubscriptions: PushSubscriptionsRepository;
  notificationSettings: NotificationSettingsRepository;
  modelRatings: ModelRatingsRepository;
  brainstorm: BrainstormRepository;
  /** Live SQLite handle for DB maintenance/admin endpoints (zero SQL in server). */
  db: SqliteDb;
  /** Resolved on-disk path for the handle (`null` for `:memory:`). */
  dbPath: string | null;
}
export function createRepositories(db: SqliteDb): Repositories {
  return {
    projects: new ProjectsRepository(db),
    profiles: new ProfilesRepository(db),
    threads: new ThreadsRepository(db),
    threadEvents: new ThreadEventsRepository(db),
    threadSessions: new ThreadSessionsRepository(db),
    threadSettings: new ThreadSettingsRepository(db),
    timeSettings: new TimeSettingsRepository(db),
    calendarEvents: new CalendarEventsRepository(db),
    harnessUpdateNotices: new HarnessUpdateNoticesRepository(db),
    browserRecipes: new BrowserRecipesRepository(db),
    notes: new NotesRepository(db),
    tickets: new TicketsRepository(db),
    ticketSteps: new TicketStepsRepository(db),
    fileLocks: new FileLocksRepository(db),
    handovers: new HandoversRepository(db),
    prompts: new PromptsRepository(db),
    threadAttachments: new ThreadAttachmentsRepository(db),
    threadQueue: new ThreadQueueRepository(db),
    mcpServers: new McpServersRepository(db),
    projectMemories: new ProjectMemoriesRepository(db),
    sshHosts: new SshHostsRepository(db),
    dbConnections: new DbConnectionsRepository(db),
    serviceInstances: new ServiceInstancesRepository(db),
    scheduledTasks: new ScheduledTasksRepository(db),
    secretRequests: new SecretRequestsRepository(db),
    auditEvents: new AuditEventsRepository(db),
    waitlist: new WaitlistRepository(db),
    meshSettings: new MeshSettingsRepository(db),
    meshNodes: new MeshNodesRepository(db),
    mcpOauthClients: new McpOauthClientsRepository(db),
    mcpOauthTokens: new McpOauthTokensRepository(db),
    prWatches: new PrWatchesRepository(db),
    installedPlugins: new InstalledPluginsRepository(db),
    pluginMarketplaces: new PluginMarketplacesRepository(db),
    threadMcpOverrides: new ThreadMcpOverridesRepository(db),
    apiCollections: new ApiCollectionsRepository(db),
    apiRequests: new ApiRequestsRepository(db),
    testRuns: new TestRunsRepository(db),
    healthMonitors: new HealthMonitorsRepository(db),
    pairedDevices: new PairedDevicesRepository(db),
    pairingTokens: new PairingTokensRepository(db),
    pushSubscriptions: new PushSubscriptionsRepository(db),
    notificationSettings: new NotificationSettingsRepository(db),
    modelRatings: new ModelRatingsRepository(db),
    brainstorm: new BrainstormRepository(db),
    db,
    dbPath: dbLocationPath(db),
  };
}

// ---- Endpoint health monitors (priority-dev-tools blueprint D3) ----

function toHealthMonitor(r: any): HealthMonitorRecord {
  return {
    id: r.id,
    actorId: r.actor_id,
    projectId: r.project_id ?? null,
    name: r.name,
    url: r.url,
    expectedStatus: Number(r.expected_status),
    intervalMs: Number(r.interval_ms),
    timeoutMs: Number(r.timeout_ms),
    enabled: Number(r.enabled ?? 1) !== 0,
    lastStatus: r.last_status === null || r.last_status === undefined ? null : Number(r.last_status),
    lastLatencyMs:
      r.last_latency_ms === null || r.last_latency_ms === undefined ? null : Number(r.last_latency_ms),
    lastOk: r.last_ok === null || r.last_ok === undefined ? null : Number(r.last_ok) !== 0,
    lastError: r.last_error ?? null,
    lastCheckedAt:
      r.last_checked_at === null || r.last_checked_at === undefined ? null : Number(r.last_checked_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export class HealthMonitorsRepository {
  constructor(private db: SqliteDb) {}

  create(input: CreateHealthMonitorInput & { actorId: string }): HealthMonitorRecord {
    const ts = now();
    const rec: HealthMonitorRecord = {
      id: uid(),
      actorId: input.actorId || DEFAULT_ACTOR,
      projectId: input.projectId ?? null,
      name: input.name,
      url: input.url,
      expectedStatus: input.expectedStatus ?? 200,
      intervalMs: input.intervalMs ?? 60_000,
      timeoutMs: input.timeoutMs ?? 10_000,
      enabled: input.enabled ?? true,
      lastStatus: null,
      lastLatencyMs: null,
      lastOk: null,
      lastError: null,
      lastCheckedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO health_monitors
          (id, actor_id, project_id, name, url, expected_status, interval_ms, timeout_ms, enabled,
           last_status, last_latency_ms, last_ok, last_error, last_checked_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.id,
        rec.actorId,
        rec.projectId,
        rec.name,
        rec.url,
        rec.expectedStatus,
        rec.intervalMs,
        rec.timeoutMs,
        rec.enabled ? 1 : 0,
        rec.lastStatus,
        rec.lastLatencyMs,
        rec.lastOk === null ? null : rec.lastOk ? 1 : 0,
        rec.lastError,
        rec.lastCheckedAt,
        rec.createdAt,
        rec.updatedAt,
      );
    return rec;
  }

  get(id: string): HealthMonitorRecord | null {
    const r = this.db.prepare(`SELECT * FROM health_monitors WHERE id=?`).get(id) as any;
    return r ? toHealthMonitor(r) : null;
  }

  list(filter: { actorId?: string; projectId?: string | null; enabled?: boolean } = {}): HealthMonitorRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.actorId) {
      clauses.push(`actor_id=?`);
      params.push(filter.actorId);
    }
    if (filter.projectId !== undefined) {
      clauses.push(`project_id IS ?`);
      params.push(filter.projectId);
    }
    if (filter.enabled !== undefined) {
      clauses.push(`enabled=?`);
      params.push(filter.enabled ? 1 : 0);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM health_monitors${where} ORDER BY created_at ASC, id ASC`)
      .all(...params) as any[];
    return rows.map(toHealthMonitor);
  }

  /** Enabled monitors whose next check is due (`last_checked_at` NULL counts as due). */
  listDue(nowMs: number): HealthMonitorRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM health_monitors
         WHERE enabled=1 AND (last_checked_at IS NULL OR (last_checked_at + interval_ms) <= ?)
         ORDER BY created_at ASC, id ASC`,
      )
      .all(nowMs) as any[];
    return rows.map(toHealthMonitor);
  }

  patch(id: string, patch: PatchHealthMonitorInput): HealthMonitorRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    const next = {
      name: patch.name ?? existing.name,
      url: patch.url ?? existing.url,
      expectedStatus: patch.expectedStatus ?? existing.expectedStatus,
      intervalMs: patch.intervalMs ?? existing.intervalMs,
      timeoutMs: patch.timeoutMs ?? existing.timeoutMs,
      enabled: patch.enabled ?? existing.enabled,
    };
    this.db
      .prepare(
        `UPDATE health_monitors
         SET name=?, url=?, expected_status=?, interval_ms=?, timeout_ms=?, enabled=?, updated_at=?
         WHERE id=?`,
      )
      .run(
        next.name,
        next.url,
        next.expectedStatus,
        next.intervalMs,
        next.timeoutMs,
        next.enabled ? 1 : 0,
        now(),
        id,
      );
    return this.get(id);
  }

  /**
   * Persist one real check outcome. `lastOk=false` with `lastError` is the
   * honest failure shape; a successful check clears `last_error`.
   */
  recordCheckResult(
    id: string,
    result: {
      lastStatus: number | null;
      lastLatencyMs: number | null;
      lastOk: boolean;
      lastError: string | null;
      lastCheckedAt: number;
    },
  ): HealthMonitorRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE health_monitors
         SET last_status=?, last_latency_ms=?, last_ok=?, last_error=?, last_checked_at=?, updated_at=?
         WHERE id=?`,
      )
      .run(
        result.lastStatus,
        result.lastLatencyMs,
        result.lastOk ? 1 : 0,
        result.lastError,
        result.lastCheckedAt,
        now(),
        id,
      );
    return this.get(id);
  }

  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM health_monitors WHERE id=?`).run(id);
    return Number(res.changes) > 0;
  }
}

// ---- Thread task-completion ratings (thread-rating-feedback-loop-blueprint §2) ----

function toModelRating(r: any): ModelRatingRecord {
  return {
    id: String(r.id),
    threadId: String(r.thread_id),
    turnKey: String(r.turn_key),
    turnSeq: r.turn_seq === null || r.turn_seq === undefined ? null : Number(r.turn_seq),
    profileId: r.profile_id === null || r.profile_id === undefined ? null : String(r.profile_id),
    harnessId: String(r.harness_id),
    model: r.model === null || r.model === undefined ? null : String(r.model),
    taskKind: r.task_kind === null || r.task_kind === undefined ? null : (String(r.task_kind) as RatingTaskKind),
    rating: Number(r.rating),
    note: r.note === null || r.note === undefined ? null : String(r.note),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export class ModelRatingsRepository {
  constructor(private db: SqliteDb) {}

  upsert(input: {
    threadId: string;
    turnSeq?: number | null;
    profileId?: string | null;
    harnessId: string;
    model?: string | null;
    taskKind?: RatingTaskKind | null;
    rating: number;
    note?: string | null;
  }): ModelRatingRecord {
    const ts = now();
    const turnSeq = input.turnSeq === undefined || input.turnSeq === null ? null : input.turnSeq;
    const turnKey = ratingTurnKey(turnSeq);
    const id = uid();
    this.db
      .prepare(
        `INSERT INTO model_ratings
          (id, thread_id, turn_key, turn_seq, profile_id, harness_id, model, task_kind, rating, note, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(thread_id, turn_key) DO UPDATE SET
           profile_id = excluded.profile_id,
           harness_id = excluded.harness_id,
           model = excluded.model,
           task_kind = excluded.task_kind,
           rating = excluded.rating,
           note = excluded.note,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.threadId,
        turnKey,
        turnSeq,
        input.profileId ?? null,
        input.harnessId,
        input.model ?? null,
        input.taskKind ?? null,
        input.rating,
        input.note ?? null,
        ts,
        ts,
      );
    const row = this.db
      .prepare(`SELECT * FROM model_ratings WHERE thread_id=? AND turn_key=?`)
      .get(input.threadId, turnKey) as any;
    return toModelRating(row);
  }

  get(id: string): ModelRatingRecord | null {
    const row = this.db.prepare(`SELECT * FROM model_ratings WHERE id=?`).get(id) as any;
    return row ? toModelRating(row) : null;
  }

  listByThread(threadId: string): ModelRatingRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM model_ratings WHERE thread_id=? ORDER BY COALESCE(turn_seq, -1) ASC, updated_at DESC`)
      .all(threadId) as any[];
    return rows.map(toModelRating);
  }

  listAll(filter: { harnessId?: string; model?: string; taskKind?: RatingTaskKind } = {}): ModelRatingRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.harnessId) {
      clauses.push(`harness_id=?`);
      params.push(filter.harnessId);
    }
    if (filter.model) {
      clauses.push(`model=?`);
      params.push(filter.model);
    }
    if (filter.taskKind) {
      clauses.push(`task_kind=?`);
      params.push(filter.taskKind);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM model_ratings${where} ORDER BY updated_at DESC, id ASC`)
      .all(...params) as any[];
    return rows.map(toModelRating);
  }

  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM model_ratings WHERE id=?`).run(id);
    return Number(res.changes) > 0;
  }
}

// ---- Brainstorm dual-surface boards (brainstorm-dual-surface-blueprint §4) ----

function toBrainstormBoard(r: any): BrainstormBoardRecord {
  return {
    id: String(r.id),
    projectId: r.project_id === null || r.project_id === undefined ? null : String(r.project_id),
    threadId: r.thread_id === null || r.thread_id === undefined ? null : String(r.thread_id),
    title: String(r.title),
    sceneJson: String(r.scene_json),
    semanticJson: String(r.semantic_json),
    asciiCache: String(r.ascii_cache),
    version: Number(r.version),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toBrainstormDecision(r: any): BrainstormDecisionRecord {
  return {
    id: String(r.id),
    boardId: String(r.board_id),
    nodeId: r.node_id === null || r.node_id === undefined ? null : String(r.node_id),
    title: String(r.title),
    status: String(r.status) as BrainstormDecisionStatus,
    rationale: String(r.rationale ?? ""),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toBrainstormTask(r: any): BrainstormTaskRecord {
  return {
    id: String(r.id),
    boardId: String(r.board_id),
    title: String(r.title),
    description: String(r.description ?? ""),
    dependsOn: parseJsonArray<string>(r.depends_on_json),
    taskKind: String(r.task_kind ?? "general"),
    estTokensP50:
      r.est_tokens_p50 === null || r.est_tokens_p50 === undefined
        ? null
        : Number(r.est_tokens_p50),
    estTokensP90:
      r.est_tokens_p90 === null || r.est_tokens_p90 === undefined
        ? null
        : Number(r.est_tokens_p90),
    actualTokens:
      r.actual_tokens === null || r.actual_tokens === undefined
        ? null
        : Number(r.actual_tokens),
    calendarEventId:
      r.calendar_event_id === null || r.calendar_event_id === undefined
        ? null
        : String(r.calendar_event_id),
    status: String(r.status ?? "draft") as BrainstormTaskStatus,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function countGraphElements(semanticJson: string): { nodeCount: number; edgeCount: number } {
  try {
    const parsed = JSON.parse(semanticJson) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      return {
        nodeCount: Array.isArray(obj.nodes) ? obj.nodes.length : 0,
        edgeCount: Array.isArray(obj.edges) ? obj.edges.length : 0,
      };
    }
  } catch {
    /* fall through to zero counts */
  }
  return { nodeCount: 0, edgeCount: 0 };
}

export interface BrainstormBoardCreateInput {
  title: string;
  projectId?: string | null;
  threadId?: string | null;
  sceneJson: string;
  semanticJson?: string;
  asciiCache?: string;
}

export interface BrainstormBoardUpdateInput {
  title?: string;
  projectId?: string | null;
  threadId?: string | null;
  sceneJson?: string;
  semanticJson?: string;
  asciiCache?: string;
  expectedVersion?: number;
}

export type BrainstormBoardUpdateResult =
  | { ok: true; board: BrainstormBoardRecord }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentVersion: number; board: BrainstormBoardRecord };

export interface BrainstormBoardListFilter {
  projectId?: string;
  threadId?: string;
  q?: string;
}

export interface BrainstormDecisionInput {
  title: string;
  status?: BrainstormDecisionStatus;
  rationale?: string;
  nodeId?: string | null;
}

export interface BrainstormDecisionPatch {
  title?: string;
  status?: BrainstormDecisionStatus;
  rationale?: string;
  nodeId?: string | null;
}

export interface BrainstormTaskInput {
  title: string;
  description?: string;
  dependsOn?: string[];
  taskKind?: string;
  estTokensP50?: number | null;
  estTokensP90?: number | null;
  actualTokens?: number | null;
  status?: BrainstormTaskStatus;
}

export interface BrainstormTaskPatch {
  title?: string;
  description?: string;
  dependsOn?: string[];
  taskKind?: string;
  estTokensP50?: number | null;
  estTokensP90?: number | null;
  actualTokens?: number | null;
  calendarEventId?: string | null;
  status?: BrainstormTaskStatus;
}

export class BrainstormRepository {
  constructor(private db: SqliteDb) {}

  listSummaries(filter: BrainstormBoardListFilter = {}): BrainstormBoardSummary[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.projectId !== undefined) {
      where.push("b.project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.threadId !== undefined) {
      where.push("b.thread_id = ?");
      params.push(filter.threadId);
    }
    if (filter.q !== undefined && filter.q.trim() !== "") {
      where.push("instr(lower(b.title), lower(?)) > 0");
      params.push(filter.q.trim());
    }
    const sql = `SELECT b.*,
      (SELECT COUNT(*) FROM brainstorm_decisions d WHERE d.board_id = b.id) AS decision_count,
      (SELECT COUNT(*) FROM brainstorm_tasks t WHERE t.board_id = b.id) AS task_count
      FROM brainstorm_boards b
      ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY b.updated_at DESC, b.id ASC`;
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map((r) => {
      const counts = countGraphElements(String(r.semantic_json ?? ""));
      return {
        id: String(r.id),
        projectId: r.project_id === null || r.project_id === undefined ? null : String(r.project_id),
        threadId: r.thread_id === null || r.thread_id === undefined ? null : String(r.thread_id),
        title: String(r.title),
        nodeCount: counts.nodeCount,
        edgeCount: counts.edgeCount,
        decisionCount: Number(r.decision_count ?? 0),
        taskCount: Number(r.task_count ?? 0),
        version: Number(r.version),
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
      };
    });
  }

  get(id: string): BrainstormBoardRecord | null {
    const row = this.db.prepare(`SELECT * FROM brainstorm_boards WHERE id=?`).get(id) as any;
    return row ? toBrainstormBoard(row) : null;
  }

  getLatestByThread(threadId: string): BrainstormBoardRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM brainstorm_boards WHERE thread_id=? ORDER BY updated_at DESC, id ASC LIMIT 1`,
      )
      .get(threadId) as any;
    return row ? toBrainstormBoard(row) : null;
  }

  create(input: BrainstormBoardCreateInput): BrainstormBoardRecord {
    const ts = now();
    const id = uid();
    let semanticJson = input.semanticJson;
    let asciiCache = input.asciiCache;
    if (semanticJson === undefined || asciiCache === undefined) {
      const graph = compileExcalidrawToGraph(input.sceneJson);
      if (semanticJson === undefined) semanticJson = JSON.stringify(graph);
      if (asciiCache === undefined) asciiCache = renderGraphAsAscii(graph);
    }
    this.db
      .prepare(
        `INSERT INTO brainstorm_boards
          (id, project_id, thread_id, title, scene_json, semantic_json, ascii_cache, version, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.projectId ?? null,
        input.threadId ?? null,
        input.title,
        input.sceneJson,
        semanticJson,
        asciiCache,
        1,
        ts,
        ts,
      );
    return this.get(id)!;
  }

  update(id: string, input: BrainstormBoardUpdateInput): BrainstormBoardUpdateResult {
    const current = this.get(id);
    if (!current) return { ok: false, reason: "not_found" };
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      return {
        ok: false,
        reason: "conflict",
        currentVersion: current.version,
        board: current,
      };
    }
    const ts = now();
    const sceneJson = input.sceneJson !== undefined ? input.sceneJson : current.sceneJson;
    let semanticJson = input.semanticJson;
    let asciiCache = input.asciiCache;
    if (input.sceneJson !== undefined && (semanticJson === undefined || asciiCache === undefined)) {
      const graph = compileExcalidrawToGraph(sceneJson);
      if (semanticJson === undefined) semanticJson = JSON.stringify(graph);
      if (asciiCache === undefined) asciiCache = renderGraphAsAscii(graph);
    }
    const next = {
      title: input.title !== undefined ? input.title : current.title,
      projectId: input.projectId !== undefined ? input.projectId : current.projectId,
      threadId: input.threadId !== undefined ? input.threadId : current.threadId,
      sceneJson,
      semanticJson: semanticJson !== undefined ? semanticJson : current.semanticJson,
      asciiCache: asciiCache !== undefined ? asciiCache : current.asciiCache,
      version: current.version + 1,
      updatedAt: ts,
    };
    const res = this.db
      .prepare(
        `UPDATE brainstorm_boards
         SET project_id=?, thread_id=?, title=?, scene_json=?, semantic_json=?, ascii_cache=?, version=?, updated_at=?
         WHERE id=? AND version=?`,
      )
      .run(
        next.projectId,
        next.threadId,
        next.title,
        next.sceneJson,
        next.semanticJson,
        next.asciiCache,
        next.version,
        next.updatedAt,
        id,
        current.version,
      );
    if (Number(res.changes) === 0) {
      const latest = this.get(id);
      if (!latest) return { ok: false, reason: "not_found" };
      return {
        ok: false,
        reason: "conflict",
        currentVersion: latest.version,
        board: latest,
      };
    }
    return { ok: true, board: this.get(id)! };
  }

  delete(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM brainstorm_boards WHERE id=?`).run(id);
    return Number(res.changes) > 0;
  }

  touchBoard(boardId: string): void {
    this.db.prepare(`UPDATE brainstorm_boards SET updated_at=? WHERE id=?`).run(now(), boardId);
  }

  listDecisions(boardId: string): BrainstormDecisionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM brainstorm_decisions WHERE board_id=? ORDER BY created_at ASC, id ASC`,
      )
      .all(boardId) as any[];
    return rows.map(toBrainstormDecision);
  }

  getDecision(id: string): BrainstormDecisionRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM brainstorm_decisions WHERE id=?`)
      .get(id) as any;
    return row ? toBrainstormDecision(row) : null;
  }

  createDecision(boardId: string, input: BrainstormDecisionInput): BrainstormDecisionRecord {
    const ts = now();
    const id = uid();
    this.db
      .prepare(
        `INSERT INTO brainstorm_decisions
          (id, board_id, node_id, title, status, rationale, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        boardId,
        input.nodeId ?? null,
        input.title,
        input.status ?? "open",
        input.rationale ?? "",
        ts,
        ts,
      );
    this.touchBoard(boardId);
    return this.getDecision(id)!;
  }

  updateDecision(id: string, input: BrainstormDecisionPatch): BrainstormDecisionRecord | null {
    const current = this.getDecision(id);
    if (!current) return null;
    const ts = now();
    const next: BrainstormDecisionRecord = {
      ...current,
      title: input.title !== undefined ? input.title : current.title,
      status: input.status !== undefined ? input.status : current.status,
      rationale: input.rationale !== undefined ? input.rationale : current.rationale,
      nodeId: input.nodeId !== undefined ? input.nodeId : current.nodeId,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `UPDATE brainstorm_decisions
         SET node_id=?, title=?, status=?, rationale=?, updated_at=?
         WHERE id=?`,
      )
      .run(next.nodeId, next.title, next.status, next.rationale, next.updatedAt, id);
    this.touchBoard(current.boardId);
    return this.getDecision(id);
  }

  deleteDecision(id: string): boolean {
    const current = this.getDecision(id);
    if (!current) return false;
    const res = this.db.prepare(`DELETE FROM brainstorm_decisions WHERE id=?`).run(id);
    if (Number(res.changes) > 0) this.touchBoard(current.boardId);
    return Number(res.changes) > 0;
  }

  listTasks(boardId: string): BrainstormTaskRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM brainstorm_tasks WHERE board_id=? ORDER BY created_at ASC, id ASC`)
      .all(boardId) as any[];
    return rows.map(toBrainstormTask);
  }

  getTask(id: string): BrainstormTaskRecord | null {
    const row = this.db.prepare(`SELECT * FROM brainstorm_tasks WHERE id=?`).get(id) as any;
    return row ? toBrainstormTask(row) : null;
  }

  createTask(boardId: string, input: BrainstormTaskInput): BrainstormTaskRecord {
    const ts = now();
    const id = uid();
    this.db
      .prepare(
        `INSERT INTO brainstorm_tasks
          (id, board_id, title, description, depends_on_json, task_kind,
           est_tokens_p50, est_tokens_p90, actual_tokens, calendar_event_id, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        boardId,
        input.title,
        input.description ?? "",
        JSON.stringify(input.dependsOn ?? []),
        input.taskKind ?? "general",
        input.estTokensP50 ?? null,
        input.estTokensP90 ?? null,
        input.actualTokens ?? null,
        null,
        input.status ?? "draft",
        ts,
        ts,
      );
    this.touchBoard(boardId);
    return this.getTask(id)!;
  }

  updateTask(id: string, input: BrainstormTaskPatch): BrainstormTaskRecord | null {
    const current = this.getTask(id);
    if (!current) return null;
    const ts = now();
    const next: BrainstormTaskRecord = {
      ...current,
      title: input.title !== undefined ? input.title : current.title,
      description: input.description !== undefined ? input.description : current.description,
      dependsOn: input.dependsOn !== undefined ? input.dependsOn : current.dependsOn,
      taskKind: input.taskKind !== undefined ? input.taskKind : current.taskKind,
      estTokensP50:
        input.estTokensP50 !== undefined ? input.estTokensP50 : current.estTokensP50,
      estTokensP90:
        input.estTokensP90 !== undefined ? input.estTokensP90 : current.estTokensP90,
      actualTokens:
        input.actualTokens !== undefined ? input.actualTokens : current.actualTokens,
      calendarEventId:
        input.calendarEventId !== undefined
          ? input.calendarEventId
          : current.calendarEventId,
      status: input.status !== undefined ? input.status : current.status,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `UPDATE brainstorm_tasks
         SET title=?, description=?, depends_on_json=?, task_kind=?,
             est_tokens_p50=?, est_tokens_p90=?, actual_tokens=?, calendar_event_id=?,
             status=?, updated_at=?
         WHERE id=?`,
      )
      .run(
        next.title,
        next.description,
        JSON.stringify(next.dependsOn),
        next.taskKind,
        next.estTokensP50,
        next.estTokensP90,
        next.actualTokens,
        next.calendarEventId,
        next.status,
        next.updatedAt,
        id,
      );
    this.touchBoard(current.boardId);
    return this.getTask(id);
  }

  deleteTask(id: string): boolean {
    const current = this.getTask(id);
    if (!current) return false;
    const res = this.db.prepare(`DELETE FROM brainstorm_tasks WHERE id=?`).run(id);
    if (Number(res.changes) > 0) this.touchBoard(current.boardId);
    return Number(res.changes) > 0;
  }
}
