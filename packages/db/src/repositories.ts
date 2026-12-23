import { randomUUID } from "node:crypto";
import type {
  BrowserRecipe,
  ChecklistItem,
  CreateBrowserRecipeInput,
  CreateNoteInput,
  CreateProfileInput,
  CreateProjectInput,
  CreateThreadInput,
  NormalizedEvent,
  NoteRecord,
  PatchNoteInput,
  PatchProfileInput,
  PatchProjectInput,
  PatchThreadInput,
  ProfileRecord,
  ProjectRecord,
  ThreadEventRecord,
  ThreadRecord,
  ThreadSessionRecord,
  UpdateBrowserRecipeInput,
} from "@noodlecup/domain";
import type { SqliteDb } from "./client.js";

const now = () => Date.now();
const uid = () => randomUUID();
const DEFAULT_ACTOR = "local-user";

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
  return {
    id: r.id, actorId: r.actor_id, projectId: r.project_id ?? null, profileId: r.profile_id, title: r.title,
    harnessSessionId: r.harness_session_id ?? null, model: r.model ?? null, effort: r.effort ?? null,
    branchName: r.branch_name ?? null,
    permissionMode: r.permission_mode, status: r.status, lastError: r.last_error ?? null,
    pinnedAt: r.pinned_at ?? null, archivedAt: r.archived_at ?? null,
    lastReadAt: r.last_read_at ?? 0, notificationLevel: r.notification_level ?? "inherit",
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
    const tSess = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tx = this.db.prepare(`DELETE FROM thread_events WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)`);
    const tx2 = this.db.prepare(`DELETE FROM threads WHERE project_id=?`);
    const tx3 = this.db.prepare(`DELETE FROM projects WHERE id=?`);
    this.db.exec("BEGIN IMMEDIATE");
    try { tSess.run(id); tx.run(id); tx2.run(id); const res = tx3.run(id); this.db.exec("COMMIT"); return Number(res.changes) > 0; }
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
  delete(id: string, opts?: { cascade?: boolean }): boolean {
    if (!opts?.cascade) {
      const r = this.db.prepare(`DELETE FROM profiles WHERE id=?`).run(id);
      return Number(r.changes) > 0;
    }
    // No cross-table join; ordered deletes inside one transaction.
    const tSess = this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tx1 = this.db.prepare(`DELETE FROM thread_events WHERE thread_id IN (SELECT id FROM threads WHERE profile_id=?)`);
    const tx2 = this.db.prepare(`DELETE FROM threads WHERE profile_id=?`);
    const tx3 = this.db.prepare(`DELETE FROM profiles WHERE id=?`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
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
      createdAt: ts, updatedAt: ts,
    };
    this.db.prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,harness_session_id,model,effort,branch_name,permission_mode,status,last_error,pinned_at,archived_at,last_read_at,notification_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(rec.id, rec.actorId, rec.projectId, rec.profileId, rec.title, rec.harnessSessionId ?? null, rec.model ?? null, rec.effort ?? null, rec.branchName ?? null, rec.permissionMode, rec.status, rec.lastError ?? null, rec.pinnedAt ?? null, rec.archivedAt ?? null, rec.lastReadAt ?? 0, rec.notificationLevel ?? "inherit", rec.createdAt, rec.updatedAt);
    return rec;
  }
  /** `undefined` → all threads, `null` → projectless only, id → that project's threads. Pinned first. */
  list(projectId?: string | null): ThreadRecord[] {
    const rows = (projectId === undefined
      ? this.db.prepare(`SELECT * FROM threads ORDER BY pinned_at IS NULL, updated_at DESC`).all()
      : projectId === null
        ? this.db.prepare(`SELECT * FROM threads WHERE project_id IS NULL ORDER BY pinned_at IS NULL, updated_at DESC`).all()
        : this.db.prepare(`SELECT * FROM threads WHERE project_id=? ORDER BY pinned_at IS NULL, updated_at DESC`).all(projectId)) as any[];
    return rows.map(toThread);
  }
  listByProfile(profileId: string): ThreadRecord[] {
    return (this.db.prepare(`SELECT * FROM threads WHERE profile_id=? ORDER BY updated_at DESC`).all(profileId) as any[]).map(toThread);
  }
  get(id: string): ThreadRecord | null { const r = this.db.prepare(`SELECT * FROM threads WHERE id=?`).get(id) as any; return r ? toThread(r) : null; }
  patch(id: string, input: PatchThreadInput): ThreadRecord | null {
    const cur = this.get(id); if (!cur) return null;
    const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const next = { ...cur, ...clean, updatedAt: now() } as ThreadRecord;
    this.db.prepare(`UPDATE threads SET title=?,profile_id=?,model=?,effort=?,branch_name=?,permission_mode=?,status=?,harness_session_id=?,last_error=?,pinned_at=?,archived_at=?,last_read_at=?,notification_level=?,updated_at=? WHERE id=?`)
      .run(next.title, next.profileId, next.model ?? null, next.effort ?? null, next.branchName ?? null, next.permissionMode, next.status, next.harnessSessionId ?? null, next.lastError ?? null, next.pinnedAt ?? null, next.archivedAt ?? null, next.lastReadAt ?? 0, next.notificationLevel ?? "inherit", next.updatedAt, id);
    return this.get(id);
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
      this.db.prepare(`INSERT INTO threads (id,actor_id,project_id,profile_id,title,harness_session_id,model,effort,branch_name,permission_mode,status,last_error,pinned_at,archived_at,last_read_at,notification_level,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, source.actorId, source.projectId, source.profileId, title ?? source.title, null, source.model ?? null, source.effort ?? null, source.branchName ?? null, source.permissionMode, "idle", null, null, null, ts, source.notificationLevel ?? "inherit", ts, ts);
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
      this.db.prepare(`DELETE FROM thread_sessions WHERE thread_id=?`).run(id);
      this.db.prepare(`DELETE FROM thread_events WHERE thread_id=?`).run(id);
      const r = this.db.prepare(`DELETE FROM threads WHERE id=?`).run(id);
      this.db.exec("COMMIT"); return Number(r.changes) > 0;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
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
      this.db.prepare(`UPDATE threads SET updated_at=? WHERE id=?`).run(ts, threadId);
      this.db.exec("COMMIT");
      return rec;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  listAfterSeq(threadId: string, afterSeq = 0, limit = 1000): ThreadEventRecord[] {
    return (this.db.prepare(`SELECT * FROM thread_events WHERE thread_id=? AND seq>? ORDER BY seq ASC LIMIT ?`).all(threadId, afterSeq, limit) as any[]).map(toEvent);
  }
  listByThread(threadId: string, limit = 1000): ThreadEventRecord[] { return this.listAfterSeq(threadId, 0, limit); }
  maxSeq(threadId: string): number {
    const r = this.db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM thread_events WHERE thread_id=?`).get(threadId) as any;
    return Number(r.m);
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

export interface Repositories {
  projects: ProjectsRepository;
  profiles: ProfilesRepository;
  threads: ThreadsRepository;
  threadEvents: ThreadEventsRepository;
  threadSessions: ThreadSessionsRepository;
  browserRecipes: BrowserRecipesRepository;
  notes: NotesRepository;
}
export function createRepositories(db: SqliteDb): Repositories {
  return {
    projects: new ProjectsRepository(db),
    profiles: new ProfilesRepository(db),
    threads: new ThreadsRepository(db),
    threadEvents: new ThreadEventsRepository(db),
    threadSessions: new ThreadSessionsRepository(db),
    browserRecipes: new BrowserRecipesRepository(db),
    notes: new NotesRepository(db),
  };
}
