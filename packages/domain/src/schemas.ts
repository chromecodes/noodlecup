import { z } from "zod";

export const HarnessIdSchema = z.enum(["pi", "antigravity", "opencode", "mock"]);
export type HarnessId = z.infer<typeof HarnessIdSchema>;

export const PermissionModeSchema = z.enum(["prompt", "auto"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const ThreadStatusSchema = z.enum(["idle", "running", "error"]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

/** Per-thread notification level; enum names match the `mobile` branch exactly. */
export const NotificationLevelSchema = z.enum(["inherit", "all", "input-only", "muted"]);
export type NotificationLevel = z.infer<typeof NotificationLevelSchema>;

export const ProfileStatusSchema = z.enum(["ready", "needs_auth", "rate_limited", "error"]);
export type ProfileStatus = z.infer<typeof ProfileStatusSchema>;

export const AuthMethodKindSchema = z.enum(["oauth_cli", "api_key"]);
export type AuthMethodKind = z.infer<typeof AuthMethodKindSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  name: z.string(),
  rootPath: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ProjectRecord = z.infer<typeof ProjectSchema>;

export const QuotaSnapshotSchema = z.object({
  usedPct: z.number(),
  resetsAt: z.string().optional(),
  summary: z.string().optional(),
});

export const ProfileSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  harnessId: HarnessIdSchema,
  name: z.string(),
  authMethod: AuthMethodKindSchema,
  envVarName: z.string().nullable().optional(),
  secretRef: z.string().nullable().optional(), // SecretStore ref only — never a raw secret
  credentialDir: z.string(),
  defaultModel: z.string().nullable().optional(),
  defaultEffort: z.string().nullable().optional(),
  accountLabel: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  quotaSnapshotJson: z.string().nullable().optional(),
  status: ProfileStatusSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ProfileRecord = z.infer<typeof ProfileSchema>;

export const ThreadSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  /** `null` marks a projectless thread (runs in an isolated scratch cwd). */
  projectId: z.string().nullable(),
  profileId: z.string(),
  title: z.string(),
  harnessSessionId: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  branchName: z.string().nullable().optional(),
  permissionMode: PermissionModeSchema,
  status: ThreadStatusSchema,
  lastError: z.string().nullable().optional(),
  /** Unix ms when pinned; `null`/absent means unpinned. Pinned threads sort first. */
  pinnedAt: z.number().nullable().optional(),
  /** Unix ms when archived; `null`/absent means active. */
  archivedAt: z.number().nullable().optional(),
  /** Unix ms of last read; `0` means unread. Defaults to `0` for legacy rows. */
  lastReadAt: z.number().nullable().optional(),
  /** Defaults to `"inherit"`; `null` normalizes back to `"inherit"`. */
  notificationLevel: NotificationLevelSchema.nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ThreadRecord = z.infer<typeof ThreadSchema>;

export const ThreadEventRecordSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  seq: z.number().int(),
  actorId: z.string(),
  type: z.string(),
  payloadJson: z.string(),
  createdAt: z.number(),
});
export type ThreadEventRecord = z.infer<typeof ThreadEventRecordSchema>;

// ---- Project git info (read-only, resolved server-side via `git`) ----
export const ProjectGitInfoSchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().nullable(),
  detached: z.boolean(),
});
export type ProjectGitInfo = z.infer<typeof ProjectGitInfoSchema>;

// ---- Thread usage stats (honest: null whenever the harness does not report) ----
export const ThreadStatsSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  contextUsedPct: z.number().nullable(),
  contextUsedTokens: z.number().nullable(),
  contextLimitTokens: z.number().nullable(),
});
export type ThreadStats = z.infer<typeof ThreadStatsSchema>;

/** Per-(thread, profile) native session mapping row (blueprint §4). */
export const ThreadSessionSchema = z.object({
  threadId: z.string(),
  profileId: z.string(),
  harnessSessionId: z.string(),
  contextUsedTokens: z.number().nullable().optional(),
  contextLimitTokens: z.number().nullable().optional(),
  contextUsedPct: z.number().nullable().optional(),
  lastCompactedAt: z.number().nullable().optional(),
  updatedAt: z.number(),
});
export type ThreadSessionRecord = z.infer<typeof ThreadSessionSchema>;

// ---- API request payloads (Zod-validated at the HTTP boundary) ----
export const CreateProjectSchema = z.object({
  name: z.string().min(1),
  rootPath: z.string().min(1),
  actorId: z.string().optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const CreateProfileSchema = z.object({
  harnessId: HarnessIdSchema,
  name: z.string().min(1),
  authMethod: AuthMethodKindSchema,
  envVarName: z.string().optional(),
  credentialDir: z.string().optional(),
  defaultModel: z.string().optional(),
  defaultEffort: z.string().optional(),
  actorId: z.string().optional(),
});
export type CreateProfileInput = z.infer<typeof CreateProfileSchema>;

export const PatchProfileSchema = z.object({
  secretRef: z.string().nullable().optional(),
  credentialDir: z.string().optional(),
  name: z.string().min(1).optional(),
  defaultModel: z.string().nullable().optional(),
  defaultEffort: z.string().nullable().optional(),
  envVarName: z.string().nullable().optional(),
  accountLabel: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  quotaSnapshotJson: z.string().nullable().optional(),
  status: ProfileStatusSchema.optional(),
});
export type PatchProfileInput = z.infer<typeof PatchProfileSchema>;

export const CreateThreadSchema = z.object({
  /** Omitted or `null` creates a projectless thread. */
  projectId: z.string().nullable().optional(),
  profileId: z.string().min(1),
  title: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  branchName: z.string().nullable().optional(),
  permissionMode: PermissionModeSchema.optional(),
  actorId: z.string().optional(),
});
export type CreateThreadInput = z.infer<typeof CreateThreadSchema>;

export const PatchThreadSchema = z.object({
  title: z.string().min(1).optional(),
  profileId: z.string().optional(),
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  branchName: z.string().nullable().optional(),
  permissionMode: PermissionModeSchema.optional(),
  status: ThreadStatusSchema.optional(),
  harnessSessionId: z.string().nullable().optional(),
  lastError: z.string().nullable().optional(),
  pinnedAt: z.number().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  lastReadAt: z.number().nullable().optional(),
  notificationLevel: NotificationLevelSchema.nullable().optional(),
});
export type PatchThreadInput = z.infer<typeof PatchThreadSchema>;

export const PatchProjectSchema = z.object({
  name: z.string().min(1).optional(),
  rootPath: z.string().min(1).optional(),
});
export type PatchProjectInput = z.infer<typeof PatchProjectSchema>;

// ---- Device folder browser (server-backed directory browsing) ----
export const FsEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  isGitRepo: z.boolean(),
  isHidden: z.boolean(),
});
export type FsEntry = z.infer<typeof FsEntrySchema>;

export const FsQuickRootSchema = z.object({
  label: z.string(),
  path: z.string(),
});
export type FsQuickRoot = z.infer<typeof FsQuickRootSchema>;

export const FsListResponseSchema = z.object({
  path: z.string(),
  parentPath: z.string().nullable(),
  quickRoots: z.array(FsQuickRootSchema),
  entries: z.array(FsEntrySchema),
});
export type FsListResponse = z.infer<typeof FsListResponseSchema>;

export const FsMkdirSchema = z.object({
  parentPath: z.string().min(1),
  name: z.string().min(1),
});
export type FsMkdirInput = z.infer<typeof FsMkdirSchema>;

// ---- Git branch metadata for a project root (GET /api/projects/:id/git/branches) ----
export const ProjectGitBranchesSchema = z.object({
  isGitRepo: z.boolean(),
  currentBranch: z.string().nullable(),
  detached: z.boolean(),
  branches: z.array(z.string()),
});
export type ProjectGitBranches = z.infer<typeof ProjectGitBranchesSchema>;

export const SendMessageSchema = z.object({ text: z.string().min(1) });
export const PermissionResponseSchema = z.object({ decision: z.enum(["allow", "deny"]) });
export const SecretInputSchema = z.object({ secret: z.string().min(1) });
export const LoginStartSchema = z.object({ noBrowser: z.boolean().optional() });
