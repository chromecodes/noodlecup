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

export const WorkspaceModeSchema = z.enum(["shared", "worktree"]);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const ThreadVisibilitySchema = z.enum(["visible", "hidden"]);
export type ThreadVisibility = z.infer<typeof ThreadVisibilitySchema>;

export const ThreadNotifyParentSchema = z.enum(["auto", "off"]);
export type ThreadNotifyParent = z.infer<typeof ThreadNotifyParentSchema>;

export const ThreadOriginKindSchema = z.enum(["spawn", "fork", "import", "manual"]);
export type ThreadOriginKind = z.infer<typeof ThreadOriginKindSchema>;

/** Sentinel value stored in `threads.snoozed_until` for indefinite snooze. */
export const SNOOZE_INDEFINITELY = -1;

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

export const QuotaWindowSchema = z.object({
  id: z.string(),
  label: z.string().optional(),
  window: z.string().optional(),
  group: z.string().optional(),
  usedPct: z.number(),
  resetsAt: z.string().optional(),
  summary: z.string().optional(),
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const QuotaSnapshotSchema = z.object({
  usedPct: z.number(),
  resetsAt: z.string().optional(),
  summary: z.string().optional(),
  windows: z.array(QuotaWindowSchema).optional(),
});
export type QuotaSnapshot = z.infer<typeof QuotaSnapshotSchema>;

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
  /** Unix ms when snooze expires, `-1` for indefinite snooze, or `null`/absent when active. */
  snoozedUntil: z.number().nullable().optional(),
  /** Unix ms when settled; `null`/absent means unsettled. */
  settledAt: z.number().nullable().optional(),
  /** Unix ms when auto-resume should fire after a usage-limit reset. */
  autoResumeAt: z.number().nullable().optional(),
  /** True when the user explicitly cancelled scheduled auto-resume. */
  autoResumeCancelled: z.boolean().optional(),
  /** Default workspace mode for the thread (`shared` or `worktree`). */
  workspaceMode: WorkspaceModeSchema.optional(),
  /** Parent thread ID for cloned/subagent thread trees (`null` for root threads). */
  parentThreadId: z.string().nullable().optional(),
  /** Structured provenance JSON for forked external imports. */
  forkSourceJson: z.string().nullable().optional(),
  /** Idempotent import deduplication key (`import:<source>:<externalId>`). */
  importKey: z.string().nullable().optional(),
  /** Sidebar/tree visibility (`visible` by default; `hidden` keeps background subagents tucked away). */
  visibility: ThreadVisibilitySchema.optional(),
  /** Parent completion wake-up policy (`off` by default; live spawns opt into `auto`). */
  notifyParent: ThreadNotifyParentSchema.optional(),
  /** Immutable thread provenance (`spawn` | `fork` | `import` | `manual`). */
  originKind: ThreadOriginKindSchema.nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ThreadRecord = z.infer<typeof ThreadSchema>;

export const ForkSourceMetaSchema = z.object({
  source: z.string(),
  externalId: z.string(),
  originalTitle: z.string().nullable().optional(),
  childCount: z.number().int().min(0).optional(),
  importedAt: z.number(),
  forkMode: z.boolean().optional(),
});
export type ForkSourceMeta = z.infer<typeof ForkSourceMetaSchema>;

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

// ---- Full git status for a project root (GET /api/projects/:id/git/status) ----
/**
 * Everything the branch selector needs for one project root. Non-git or
 * missing paths report `isGitRepo: false` with otherwise-empty fields.
 */
export const GitStatusSchema = z.object({
  isGitRepo: z.boolean(),
  /** Branch name, or the short SHA when `detached` is true. */
  branch: z.string().nullable(),
  detached: z.boolean(),
  dirty: z.boolean(),
  changedCount: z.number(),
  /** Commits ahead of the upstream branch; 0 when no upstream is configured. */
  ahead: z.number(),
  behind: z.number(),
  /** True when this checkout is a linked `git worktree` rather than the main one. */
  isWorktree: z.boolean(),
  /** Absolute path of the current working tree when `isGitRepo`. */
  worktreePath: z.string().nullable(),
  /** Short display label: directory basename, or "main checkout" when primary. */
  worktreeLabel: z.string().nullable(),
  branches: z.array(z.string()),
});
export type GitStatus = z.infer<typeof GitStatusSchema>;

// ---- Project git diff (GET /api/projects/:id/git/diff) ----
/** One changed path with its unified patch text (empty for untracked previews). */
export const GitDiffFileSchema = z.object({
  path: z.string(),
  status: z.enum(["modified", "added", "deleted", "renamed", "untracked"]),
  staged: z.boolean(),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string(),
});
export type GitDiffFile = z.infer<typeof GitDiffFileSchema>;

/**
 * Full working-tree diff for a project root. Non-git or missing paths report
 * `isGitRepo: false` with otherwise-empty fields; huge diffs set
 * `truncated: true` once the total patch exceeds the server-side cap.
 */
export const ProjectGitDiffSchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().nullable(),
  files: z.array(GitDiffFileSchema),
  totalAdditions: z.number(),
  totalDeletions: z.number(),
  truncated: z.boolean(),
});
export type ProjectGitDiff = z.infer<typeof ProjectGitDiffSchema>;

// ---- Project git history graph (GET /api/projects/:id/git/graph) ----
/** One decoration on a commit: HEAD marker, local branch, remote branch, or tag. */
export const GitRefSchema = z.object({
  kind: z.enum(["head", "branch", "remote", "tag"]),
  name: z.string(),
});
export type GitRef = z.infer<typeof GitRefSchema>;

/** One commit node of the history graph, exactly as `git log --format` reported it. */
export const GitCommitNodeSchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  parents: z.array(z.string()),
  author: z.string(),
  /** Strict ISO-8601 author date (`%aI`). */
  authorDate: z.string(),
  subject: z.string(),
  refs: z.array(GitRefSchema),
});
export type GitCommitNode = z.infer<typeof GitCommitNodeSchema>;

/** One entry of `git worktree list --porcelain` (first entry is the main checkout). */
export const GitWorktreeInfoSchema = z.object({
  path: z.string(),
  /** Commit SHA the worktree sits on; null for bare worktrees. */
  head: z.string().nullable(),
  /** Short branch name (`refs/heads/<name>` stripped); null when detached or bare. */
  branch: z.string().nullable(),
  detached: z.boolean(),
  bare: z.boolean(),
  locked: z.boolean(),
  lockReason: z.string().nullable(),
  prunable: z.boolean(),
  isMain: z.boolean(),
});
export type GitWorktreeInfo = z.infer<typeof GitWorktreeInfoSchema>;

/** Honest ahead/behind counts of one local branch relative to the base branch. */
export const GitBranchComparisonSchema = z.object({
  branch: z.string(),
  baseBranch: z.string(),
  ahead: z.number(),
  behind: z.number(),
});
export type GitBranchComparison = z.infer<typeof GitBranchComparisonSchema>;

/** One real pull request as reported by `gh pr list` (never fabricated server-side). */
export const GitPullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  state: z.enum(["OPEN", "MERGED", "CLOSED"]),
  isDraft: z.boolean(),
  headRefName: z.string(),
  baseRefName: z.string(),
  url: z.string().nullable(),
  mergeCommitOid: z.string().nullable(),
  author: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type GitPullRequest = z.infer<typeof GitPullRequestSchema>;

/**
 * Pull-request list for a project root. `available: false` carries an honest
 * `reason` (gh missing, unauthenticated, non-GitHub repo, …) and `prs: []`.
 */
export const ProjectGitPrsSchema = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  prs: z.array(GitPullRequestSchema),
});
export type ProjectGitPrs = z.infer<typeof ProjectGitPrsSchema>;

/**
 * Full history graph for a project root: topo-ordered commit nodes, local
 * branches, and linked worktrees. Non-git or missing paths report
 * `isGitRepo: false` with otherwise-empty fields; `truncated` is true when the
 * server clamped the commit list to the requested limit.
 */
export const ProjectGitGraphSchema = z.object({
  isGitRepo: z.boolean(),
  currentBranch: z.string().nullable(),
  detachedHead: z.boolean(),
  commits: z.array(GitCommitNodeSchema),
  branches: z.array(z.string()),
  worktrees: z.array(GitWorktreeInfoSchema),
  truncated: z.boolean(),
  /** Detected real default/base branch (`origin/HEAD` → `main` → `master` → current); absent on old payloads. */
  baseBranch: z.string().nullable().optional(),
  /** Per-branch ahead/behind vs `baseBranch` (capped server-side); absent when unavailable. */
  branchComparisons: z.array(GitBranchComparisonSchema).optional(),
});
export type ProjectGitGraph = z.infer<typeof ProjectGitGraphSchema>;

// ---- Single-commit detail (GET /api/projects/:id/git/commits/:hash) ----
/** One changed file in a commit; `null` counts stay honest (binary/rename). */
export const GitCommitFileChangeSchema = z.object({
  path: z.string(),
  status: z.string(),
  additions: z.number().nullable(),
  deletions: z.number().nullable(),
});
export type GitCommitFileChange = z.infer<typeof GitCommitFileChangeSchema>;

/** Full detail of one commit: metadata, refs, per-file stats, bounded patch. */
export const GitCommitDetailSchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  parents: z.array(z.string()),
  author: z.string(),
  authorEmail: z.string(),
  authorDate: z.string(),
  subject: z.string(),
  body: z.string(),
  refs: z.array(GitRefSchema),
  files: z.array(GitCommitFileChangeSchema),
  patch: z.string(),
  patchTruncated: z.boolean(),
});
export type GitCommitDetail = z.infer<typeof GitCommitDetailSchema>;

// ---- Open a project/thread in an external app (POST /api/.../open-in) ----
export const OpenInAppInputSchema = z.object({
  app: z.enum(["vscode", "cursor", "zed", "files"]).default("vscode"),
  /** Optional project-relative file path (traversal-safe) for line targets. */
  path: z.string().trim().min(1).max(1024).optional(),
  line: z.number().int().min(1).max(10_000_000).optional(),
  column: z.number().int().min(1).max(10_000_000).optional(),
});
export type OpenInAppInput = z.infer<typeof OpenInAppInputSchema>;

// ---- Git branch mutations (POST /api/projects/:id/git/{checkout,branches}) ----
export const GitCheckoutInputSchema = z.object({ branch: z.string().min(1) });
export type GitCheckoutInput = z.infer<typeof GitCheckoutInputSchema>;

export const GitCreateBranchInputSchema = z.object({
  name: z.string().min(1),
  /** Switch to the new branch right away; defaults to `true`. */
  checkout: z.boolean().optional(),
});
export type GitCreateBranchInput = z.infer<typeof GitCreateBranchInputSchema>;

// ---- Thread usage stats (honest: null whenever the harness does not report) ----
export const ThreadStatsSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  /** Reasoning/thinking subset of output tokens; omitted/null when unreported. */
  reasoningTokens: z.number().nonnegative().nullable().optional(),
  cacheReadTokens: z.number().nonnegative().nullable().optional(),
  cacheWriteTokens: z.number().nonnegative().nullable().optional(),
  costUsd: z.number().nullable(),
  contextUsedPct: z.number().nullable(),
  contextUsedTokens: z.number().nullable(),
  contextLimitTokens: z.number().nullable(),
});
export type ThreadStats = z.infer<typeof ThreadStatsSchema>;

// ---- Usage module analytics (T3-popup blueprint; honest: null whenever a
// harness never reported the field — never estimated or fabricated) ----

/** Timeline windows for `GET /api/usage/summary`. */
export const UsageRangeSchema = z.enum(["24h", "1d", "3d", "7d", "30d"]);
export type UsageRange = z.infer<typeof UsageRangeSchema>;

/** Source filter for `GET /api/usage/summary`. */
export const UsageSourceFilterSchema = z.enum(["all", "noodlecup", "local"]);
export type UsageSourceFilter = z.infer<typeof UsageSourceFilterSchema>;

/** Provenance tag for usage breakdown rows. */
export const UsageOriginSchema = z.enum(["noodlecup", "local"]);
export type UsageOrigin = z.infer<typeof UsageOriginSchema>;

/** Lightweight local-scan counts attached to UsageSummary (never message bodies). */
export const UsageLocalScanInfoSchema = z.object({
  piSessions: z.number().int().nonnegative(),
  opencodeSessions: z.number().int().nonnegative(),
  antigravitySessions: z.number().int().nonnegative(),
  dedupedImported: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export type UsageLocalScanInfo = z.infer<typeof UsageLocalScanInfoSchema>;

/** Honest overall totals over real persisted `usage` events in a window. */
export const UsageOverallTotalsSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  /**
   * Real reasoning/thinking + cache tokens reported by Pi & OpenCode
   * (optional+nullable: a source that never reported them stays `null`,
   * never 0 — docs/usage-module-wireframe-layout-blueprint.md §1/§3).
   */
  reasoningTokens: z.number().nullable().optional(),
  cacheReadTokens: z.number().nullable().optional(),
  cacheWriteTokens: z.number().nullable().optional(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
  threadCount: z.number().int().nonnegative(),
  providerCount: z.number().int().nonnegative(),
});
export type UsageOverallTotals = z.infer<typeof UsageOverallTotalsSchema>;

/** One real time-series bucket (hourly or daily) inside the window. */
/** One provider's slice inside a time-series bucket (drives multi-provider area charts). */
export const UsageBucketProviderSchema = z.object({
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
});
export type UsageBucketProvider = z.infer<typeof UsageBucketProviderSchema>;

export const UsageBucketSchema = z.object({
  key: z.string(),
  label: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
  byProvider: z.record(z.string(), UsageBucketProviderSchema).optional(),
});
export type UsageBucket = z.infer<typeof UsageBucketSchema>;

/** One heatmap row (a calendar day inside the window). */
export const UsageHeatmapRowSchema = z.object({
  dayIndex: z.number().int().nonnegative(),
  dateKey: z.string(),
  label: z.string(),
  weekday: z.string(),
});
export type UsageHeatmapRow = z.infer<typeof UsageHeatmapRowSchema>;

/** One real day×hour heatmap cell derived from persisted event timestamps. */
export const UsageHeatmapCellSchema = z.object({
  dayIndex: z.number().int().nonnegative(),
  hour: z.number().int().min(0).max(23),
  eventCount: z.number().int().nonnegative(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
});
export type UsageHeatmapCell = z.infer<typeof UsageHeatmapCellSchema>;

/** Real day×hour activity grid; cell event counts sum to overall.eventCount. */
export const UsageHeatmapSchema = z.object({
  rows: z.array(UsageHeatmapRowSchema),
  cells: z.array(UsageHeatmapCellSchema),
});
export type UsageHeatmap = z.infer<typeof UsageHeatmapSchema>;

/** Usage grouped by provider account (thread → profile). */
export const UsageProviderRowSchema = z.object({
  profileId: z.string(),
  profileName: z.string(),
  harnessId: z.string(),
  accountLabel: z.string().nullable(),
  planLabel: z.string().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
  threadCount: z.number().int().nonnegative(),
  origin: UsageOriginSchema.optional(),
});
export type UsageProviderRow = z.infer<typeof UsageProviderRowSchema>;

/** Usage grouped by (model, harnessId); `model: null` when never set. */
export const UsageModelRowSchema = z.object({
  model: z.string().nullable(),
  harnessId: z.string(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
});
export type UsageModelRow = z.infer<typeof UsageModelRowSchema>;

/** Usage grouped by thread. */
export const UsageThreadRowSchema = z.object({
  threadId: z.string(),
  title: z.string(),
  projectId: z.string().nullable(),
  profileId: z.string(),
  harnessId: z.string(),
  model: z.string().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  eventCount: z.number().int().nonnegative(),
  lastEventAt: z.number(),
  origin: UsageOriginSchema.optional(),
});
export type UsageThreadRow = z.infer<typeof UsageThreadRowSchema>;

/** Full honest usage summary for one timeline window. */
export const UsageSummarySchema = z.object({
  range: UsageRangeSchema,
  sinceMs: z.number(),
  untilMs: z.number(),
  /** Minutes east of UTC used for calendar-day alignment (client-local). */
  tzOffsetMin: z.number(),
  granularity: z.enum(["hour", "day"]),
  overall: UsageOverallTotalsSchema,
  buckets: z.array(UsageBucketSchema),
  heatmap: UsageHeatmapSchema,
  byProvider: z.array(UsageProviderRowSchema),
  byModel: z.array(UsageModelRowSchema),
  byThread: z.array(UsageThreadRowSchema),
  source: UsageSourceFilterSchema.optional(),
  localScan: UsageLocalScanInfoSchema.optional(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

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
  workspaceMode: WorkspaceModeSchema.optional(),
  parentThreadId: z.string().nullable().optional(),
  visibility: ThreadVisibilitySchema.optional(),
  notifyParent: ThreadNotifyParentSchema.optional(),
  originKind: ThreadOriginKindSchema.nullable().optional(),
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
  workspaceMode: WorkspaceModeSchema.optional(),
  status: ThreadStatusSchema.optional(),
  harnessSessionId: z.string().nullable().optional(),
  lastError: z.string().nullable().optional(),
  pinnedAt: z.number().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  lastReadAt: z.number().nullable().optional(),
  notificationLevel: NotificationLevelSchema.nullable().optional(),
  snoozedUntil: z.number().nullable().optional(),
  settledAt: z.number().nullable().optional(),
  autoResumeAt: z.number().nullable().optional(),
  autoResumeCancelled: z.boolean().optional(),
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

export const ForkThreadSchema = z.object({
  upToSeq: z.number().int().min(1),
  title: z.string().min(1).optional(),
});
export type ForkThreadInput = z.infer<typeof ForkThreadSchema>;

export const SendMessageSchema = z.object({
  text: z.string().min(1),
  attachmentIds: z.array(z.string().min(1)).max(20).optional(),
});
export const PermissionResponseSchema = z.object({ decision: z.enum(["allow", "deny"]) });
export const SecretInputSchema = z.object({ secret: z.string().min(1) });
const SafeLoginArgSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((s) => !s.includes("\0"), { message: "must not contain null bytes" })
  .refine((s) => !s.startsWith("-"), { message: "must not start with '-'" });

export const LoginStartSchema = z.object({
  noBrowser: z.boolean().optional(),
  target: SafeLoginArgSchema.optional(),
  method: SafeLoginArgSchema.optional(),
});
export type LoginStartInput = z.infer<typeof LoginStartSchema>;

// ---- Browser agent (browser-agent blueprint §4: live right-panel tab) ----

/** One open tab as reported by the browser driver (GET /api/browser/tabs). */
export const BrowserTabInfoSchema = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  active: z.boolean(),
  loading: z.boolean().optional(),
});
export type BrowserTabInfo = z.infer<typeof BrowserTabInfoSchema>;

/** Takeover request details (human-in-the-loop: login / 2FA / CAPTCHA). */
export const BrowserTakeoverReasonSchema = z.enum(["login", "captcha", "2fa", "verification", "manual"]);
export type BrowserTakeoverReason = z.infer<typeof BrowserTakeoverReasonSchema>;

export const BrowserTakeoverEventSchema = z.object({
  reason: BrowserTakeoverReasonSchema,
  message: z.string(),
  requestedAt: z.number(),
  tabId: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional(),
});
export type BrowserTakeoverEvent = z.infer<typeof BrowserTakeoverEventSchema>;

/**
 * Per-project (or per-live-session) URL/domain policy. Mirrors the structural
 * shape of @noodlecup/browser's BrowserPolicy so the server can pass it straight
 * into the driver registry without conversion.
 */
export const BrowserPolicySchema = z.object({
  /** If non-empty, only these domains (and subdomains) may be visited. */
  allowedDomains: z.array(z.string().min(1)).max(100).optional(),
  /** Always-blocked domains. Takes precedence over allowedDomains. */
  deniedDomains: z.array(z.string().min(1)).max(100).optional(),
  /** Allow localhost / 127.0.0.0/8 / ::1 when explicitly opted in. */
  allowLoopback: z.boolean().optional(),
  /** Allow RFC1918 / ULA private network addresses when explicitly opted in. */
  allowPrivateNetworks: z.boolean().optional(),
  /** Ask | Auto | Full permission behaviour. Defaults to "auto". */
  permissionMode: z.enum(["prompt", "auto", "full"]).optional(),
  /** Explicitly allow browser_eval_js for this project. */
  allowEvalJs: z.boolean().optional(),
});
export type BrowserPolicy = z.infer<typeof BrowserPolicySchema>;

/** Policy applied when a project (or the default live session) has none stored. */
export const DEFAULT_BROWSER_POLICY: BrowserPolicy = { permissionMode: "auto" };

/** Live session state broadcast as `browser_state` and served by GET /api/browser/tabs. */
export const BrowserSessionStateSchema = z.object({
  session: z.string(),
  tabs: z.array(BrowserTabInfoSchema),
  activeTabId: z.string().nullable(),
  url: z.string().nullable(),
  title: z.string().nullable(),
  loading: z.boolean(),
  /** True while a human Take Over is active (input forwarding window). */
  paused: z.boolean(),
  /** True while screencast frames are being streamed to at least one watcher. */
  streaming: z.boolean(),
  takeover: BrowserTakeoverEventSchema.nullable(),
  /** Last driver/screencast error, or null when healthy. */
  error: z.string().nullable(),
});
export type BrowserSessionState = z.infer<typeof BrowserSessionStateSchema>;

// ---- HTTP request payloads for /api/browser/* ----

export const BrowserOpenInputSchema = z.object({
  url: z.string().min(1),
  session: z.string().min(1).max(64).optional(),
  newTab: z.boolean().optional(),
});
export type BrowserOpenInput = z.infer<typeof BrowserOpenInputSchema>;

export const BrowserNavigateInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  tabId: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  back: z.boolean().optional(),
  forward: z.boolean().optional(),
  reload: z.boolean().optional(),
});
export type BrowserNavigateInput = z.infer<typeof BrowserNavigateInputSchema>;

export const BrowserCloseInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  tabId: z.string().min(1).optional(),
});
export type BrowserCloseInput = z.infer<typeof BrowserCloseInputSchema>;

export const BrowserTakeoverResumeInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
});
export type BrowserTakeoverResumeInput = z.infer<typeof BrowserTakeoverResumeInputSchema>;

export const BrowserViewportModeSchema = z.enum(["desktop", "mobile", "fullscreen"]);
export type BrowserViewportMode = z.infer<typeof BrowserViewportModeSchema>;

export const BrowserViewportInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  tabId: z.string().min(1).optional(),
  mode: BrowserViewportModeSchema,
  width: z.number().int().min(200).max(5000).optional(),
  height: z.number().int().min(200).max(10000).optional(),
});
export type BrowserViewportInput = z.infer<typeof BrowserViewportInputSchema>;

export const BrowserComputedStylesInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  tabId: z.string().min(1).optional(),
  selector: z.string().min(1).max(1000),
  properties: z.array(z.string().min(1)).max(200).optional(),
});
export type BrowserComputedStylesInput = z.infer<typeof BrowserComputedStylesInputSchema>;

export const BrowserPlaywrightInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  tabId: z.string().min(1).optional(),
  script: z.string().min(1).max(200_000),
});
export type BrowserPlaywrightInput = z.infer<typeof BrowserPlaywrightInputSchema>;

export const BrowserOffscreenScrapeInputSchema = z.object({
  session: z.string().min(1).max(64).optional(),
  url: z.string().min(1).max(4096),
  partition: z.string().min(1).max(80).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
  includeHtml: z.boolean().optional(),
  maxChars: z.number().int().min(100).max(1_000_000).optional(),
});
export type BrowserOffscreenScrapeInput = z.infer<typeof BrowserOffscreenScrapeInputSchema>;

/**
 * WS `browser_input` payloads — user input forwarding during Take Over
 * (blueprint §4). `click` accepts an element target (snapshot ref or CSS
 * selector) or viewport coordinates; `type`/`scroll`/`key` forward as before.
 */
export const BrowserInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("click"),
    refOrSelector: z.string().min(1).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  z.object({
    kind: z.literal("type"),
    text: z.string(),
    refOrSelector: z.string().min(1).optional(),
    submit: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("scroll"),
    deltaX: z.number().optional(),
    deltaY: z.number().optional(),
    refOrSelector: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("wheel"),
    x: z.number().optional(),
    y: z.number().optional(),
    deltaX: z.number().optional(),
    deltaY: z.number().optional(),
  }),
  z.object({ kind: z.literal("key"), key: z.string().min(1).max(64) }),
  z.object({
    kind: z.literal("takeover"),
    active: z.boolean(),
    reason: BrowserTakeoverReasonSchema.optional(),
  }),
]);
export type BrowserInput = z.infer<typeof BrowserInputSchema>;

// ---- Browser Agent Phase 4: saved recipes + usage ----
// Clean-room schema: no cookie/credential data, only user-authored prompts.

export const BrowserRecipeSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  prompt: z.string(),
  stepsJson: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type BrowserRecipe = z.infer<typeof BrowserRecipeSchema>;

export const CreateBrowserRecipeSchema = z.object({
  projectId: z.string().min(1).nullable().optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  prompt: z.string().min(1).max(8000),
  stepsJson: z.string().max(20_000).optional(),
});
export type CreateBrowserRecipeInput = z.infer<typeof CreateBrowserRecipeSchema>;

export const UpdateBrowserRecipeSchema = z.object({
  projectId: z.string().min(1).nullable().optional(),
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  prompt: z.string().min(1).max(8000).optional(),
  stepsJson: z.string().max(20_000).nullable().optional(),
});
export type UpdateBrowserRecipeInput = z.infer<typeof UpdateBrowserRecipeSchema>;

export const BrowserUsageSummarySchema = z.object({
  /** Counters reset on server restart — explicitly current-process scope. */
  scope: z.literal("since-server-start"),
  startedAt: z.number(),
  toolCalls: z.number().int().nonnegative(),
  frames: z.number().int().nonnegative(),
  screenshots: z.number().int().nonnegative(),
  openSessions: z.number().int().nonnegative(),
  bytesTransferred: z.number().int().nonnegative(),
});
export type BrowserUsageSummary = z.infer<typeof BrowserUsageSummarySchema>;

// ---- Optional MV3 Chrome extension bridge (/ws/browser-bridge) ----

export const BrowserDriverSourceSchema = z.enum(["managed", "extension"]);
export type BrowserDriverSource = z.infer<typeof BrowserDriverSourceSchema>;

export const BrowserExtensionDriverSourceInputSchema = z.object({
  source: BrowserDriverSourceSchema,
});
export type BrowserExtensionDriverSourceInput = z.infer<typeof BrowserExtensionDriverSourceInputSchema>;

export const BrowserExtensionStatusSchema = z.object({
  connected: z.boolean(),
  paused: z.boolean(),
  extensionVersion: z.string().nullable(),
  connectedAt: z.number().nullable(),
  activeTabCount: z.number().int().nonnegative(),
  hasPendingToken: z.boolean(),
  driverSource: BrowserDriverSourceSchema,
});
export type BrowserExtensionStatus = z.infer<typeof BrowserExtensionStatusSchema>;

export const BrowserExtensionPairResultSchema = z.object({
  token: z.string(),
  wsUrl: z.string(),
  expiresInSec: z.number().int().nonnegative(),
});
export type BrowserExtensionPairResult = z.infer<typeof BrowserExtensionPairResultSchema>;

// ---- Notes (Google-Keep-style lightweight notes) ----

export const ChecklistItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  done: z.boolean(),
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const NoteKindSchema = z.enum(["text", "checklist"]);
export type NoteKind = z.infer<typeof NoteKindSchema>;

export const NoteSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  title: z.string().nullable(),
  body: z.string(),
  kind: NoteKindSchema,
  checklistItems: z.array(ChecklistItemSchema),
  pinned: z.boolean(),
  archived: z.boolean(),
  tags: z.array(z.string()),
  projectId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type NoteRecord = z.infer<typeof NoteSchema>;
/** Alias matching the module vocabulary. */
export type Note = NoteRecord;

export const CreateNoteSchema = z.object({
  title: z.string().max(500).nullable().optional(),
  body: z.string().max(100_000).optional(),
  kind: NoteKindSchema.optional(),
  checklistItems: z.array(ChecklistItemSchema).max(500).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  tags: z.array(z.string().max(80)).max(50).optional(),
  projectId: z.string().nullable().optional(),
});
export type CreateNoteInput = z.infer<typeof CreateNoteSchema>;

export const PatchNoteSchema = z.object({
  title: z.string().max(500).nullable().optional(),
  body: z.string().max(100_000).optional(),
  kind: NoteKindSchema.optional(),
  checklistItems: z.array(ChecklistItemSchema).max(500).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  tags: z.array(z.string().max(80)).max(50).optional(),
  projectId: z.string().nullable().optional(),
});
export type PatchNoteInput = z.infer<typeof PatchNoteSchema>;

// ---- Vault (Obsidian-style local markdown vault) ----

export const VaultSourceSchema = z.enum(["vault", "scratch", "archive", "project-docs"]);
export type VaultSource = z.infer<typeof VaultSourceSchema>;

export interface VaultTreeNode {
  name: string;
  /** Path relative to the source root, posix separators; `""` for the root itself. */
  path: string;
  type: "file" | "directory";
  sizeBytes?: number | null;
  modifiedAt?: number | null;
  children?: VaultTreeNode[];
}
export const VaultTreeNodeSchema: z.ZodType<VaultTreeNode> = z.lazy(() =>
  z.object({
    name: z.string(),
    path: z.string(),
    type: z.enum(["file", "directory"]),
    sizeBytes: z.number().nullable().optional(),
    modifiedAt: z.number().nullable().optional(),
    children: z.array(VaultTreeNodeSchema).optional(),
  }),
) as z.ZodType<VaultTreeNode>;

export const VaultFileSchema = z.object({
  source: VaultSourceSchema,
  path: z.string(),
  content: z.string(),
  sizeBytes: z.number(),
  lines: z.number(),
  words: z.number(),
  modifiedAt: z.number(),
});
export type VaultFile = z.infer<typeof VaultFileSchema>;

export const PutVaultFileSchema = z.object({
  source: VaultSourceSchema,
  path: z.string().min(1).max(1024),
  content: z.string().max(5_000_000),
  projectId: z.string().optional(),
});
export type PutVaultFileInput = z.infer<typeof PutVaultFileSchema>;

export const VaultArchiveInputSchema = z.object({
  source: VaultSourceSchema,
  path: z.string().min(1).max(1024),
  projectId: z.string().optional(),
  confirm: z.boolean().optional(),
});
export type VaultArchiveInput = z.infer<typeof VaultArchiveInputSchema>;

export const VaultRestoreInputSchema = z.object({
  /** Archived path, prefixed with the original source (e.g. `vault/ideas/x.md`). */
  path: z.string().min(1).max(1024),
  confirm: z.boolean().optional(),
});
export type VaultRestoreInput = z.infer<typeof VaultRestoreInputSchema>;

// ---- M0 orchestration (Track A blueprint §3.1 & §4) ----

export const TicketStatusSchema = z.enum(["open", "in_progress", "verifying", "blocked", "done", "failed"]);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const TicketRecordSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  threadId: z.string().nullable(),
  parentTicketId: z.string().nullable(),
  actorId: z.string(),
  task: z.string(),
  type: z.string(),
  size: z.string().nullable(),
  effort: z.string().nullable(),
  etaMinutes: z.number().nullable(),
  status: TicketStatusSchema,
  outcome: z.string().nullable(),
  criteria: z.array(z.string()),
  scope: z.string().nullable(),
  blockers: z.string().nullable(),
  workspaceMode: WorkspaceModeSchema,
  branchName: z.string().nullable(),
  worktreePath: z.string().nullable(),
  attemptCount: z.number().int(),
  leaseHolderId: z.string().nullable(),
  leaseExpiresAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type TicketRecord = z.infer<typeof TicketRecordSchema>;

export const CreateTicketSchema = z.object({
  projectId: z.string().min(1),
  task: z.string().min(1),
  type: z.string().min(1),
  size: z.string().min(1).nullable().optional(),
  effort: z.string().min(1).nullable().optional(),
  etaMinutes: z.number().nonnegative().nullable().optional(),
  criteria: z.union([z.array(z.string()), z.string()]).nullable().optional(),
  scope: z.string().nullable().optional(),
  parentTicketId: z.string().nullable().optional(),
  workspaceMode: WorkspaceModeSchema.optional(),
  actorId: z.string().min(1).optional(),
  threadId: z.string().nullable().optional(),
});
export type CreateTicketInput = z.infer<typeof CreateTicketSchema>;

export const PatchTicketSchema = z.object({
  status: TicketStatusSchema.optional(),
  outcome: z.string().nullable().optional(),
  blockers: z.union([z.string(), z.array(z.string())]).nullable().optional(),
  scope: z.string().nullable().optional(),
  criteria: z.union([z.array(z.string()), z.string()]).nullable().optional(),
});
export type PatchTicketInput = z.infer<typeof PatchTicketSchema>;

export const TicketStepRecordSchema = z.object({
  id: z.string(),
  ticketId: z.string(),
  seq: z.number().int(),
  actorId: z.string(),
  role: z.string(),
  kind: z.string(),
  summary: z.string(),
  payload: z.unknown(),
  createdAt: z.number(),
});
export type TicketStepRecord = z.infer<typeof TicketStepRecordSchema>;

export const FileLockRecordSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  ticketId: z.string(),
  relPath: z.string(),
  holderProfileId: z.string(),
  baseBlobHash: z.string().nullable(),
  handoverRef: z.string().nullable(),
  leaseExpiresAt: z.number(),
  acquiredAt: z.number(),
  updatedAt: z.number(),
});
export type FileLockRecord = z.infer<typeof FileLockRecordSchema>;

export const HandoverStatusSchema = z.enum(["pending", "applied", "conflict", "rejected"]);
export type HandoverStatus = z.infer<typeof HandoverStatusSchema>;

export const HandoverRecordSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  ticketId: z.string(),
  relPath: z.string(),
  baseBlobHash: z.string().nullable(),
  handoverRef: z.string().nullable(),
  tempContent: z.string(),
  mergedContent: z.string().nullable(),
  status: HandoverStatusSchema,
  conflictSummary: z.string().nullable(),
  actorId: z.string(),
  createdAt: z.number(),
  resolvedAt: z.number().nullable(),
});
export type HandoverRecord = z.infer<typeof HandoverRecordSchema>;

export const ResolveHandoverSchema = z.object({
  decision: z.enum(["apply", "reject"]),
  resolvedContent: z.string().nullable().optional(),
});
export type ResolveHandoverInput = z.infer<typeof ResolveHandoverSchema>;

export const CheckpointRecordSchema = z.object({
  ref: z.string(),
  turn: z.number().int(),
  treeHash: z.string(),
  createdAt: z.number(),
});
export type CheckpointRecord = z.infer<typeof CheckpointRecordSchema>;

export const ConflictPairSchema = z.object({
  threadA: z.string().optional(),
  branchA: z.string(),
  threadB: z.string().optional(),
  branchB: z.string(),
  files: z.array(z.string()),
});
export type ConflictPair = z.infer<typeof ConflictPairSchema>;

export const ProjectConflictsSchema = z.object({ pairs: z.array(ConflictPairSchema) });
export type ProjectConflicts = z.infer<typeof ProjectConflictsSchema>;

// ---- Chat backend P0/P1/P2 (Track A blueprint §3.2) ----

export const AttachmentKindSchema = z.enum(["image", "file"]);
export type AttachmentKind = z.infer<typeof AttachmentKindSchema>;

export const AttachmentRecordSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  actorId: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  kind: AttachmentKindSchema,
  url: z.string(),
  createdAt: z.number(),
});
export type AttachmentRecord = z.infer<typeof AttachmentRecordSchema>;

export const CreateAttachmentSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(200),
  dataBase64: z.string(),
});
export type CreateAttachmentInput = z.infer<typeof CreateAttachmentSchema>;

export const SkillRecordSchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  source: z.enum(["builtin", "project", "user"]),
});
export type SkillRecord = z.infer<typeof SkillRecordSchema>;

export const SavedPromptRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  title: z.string(),
  content: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type SavedPromptRecord = z.infer<typeof SavedPromptRecordSchema>;

export const CreatePromptSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(100_000),
});
export type CreatePromptInput = z.infer<typeof CreatePromptSchema>;

export const PatchPromptSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().min(1).max(100_000).optional(),
});
export type PatchPromptInput = z.infer<typeof PatchPromptSchema>;

export const QueuedMessageRecordSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  actorId: z.string(),
  text: z.string(),
  attachmentIds: z.array(z.string()),
  position: z.number().int(),
  createdAt: z.number(),
});
export type QueuedMessageRecord = z.infer<typeof QueuedMessageRecordSchema>;

export const CreateQueuedMessageSchema = z.object({
  text: z.string().min(1),
  attachmentIds: z.array(z.string().min(1)).max(20).optional(),
});
export type CreateQueuedMessageInput = z.infer<typeof CreateQueuedMessageSchema>;

export const RetryMessageSchema = z.object({
  upToSeq: z.number().int().min(1).optional(),
});
export type RetryMessageInput = z.infer<typeof RetryMessageSchema>;

export const ProjectFilesResponseSchema = z.object({
  files: z.array(z.string()),
  truncated: z.boolean(),
});
export type ProjectFilesResponse = z.infer<typeof ProjectFilesResponseSchema>;

export const GitStageInputSchema = z.object({
  paths: z.array(z.string().min(1)).max(500).optional(),
  all: z.boolean().optional(),
});
export type GitStageInput = z.infer<typeof GitStageInputSchema>;

export const GitCommitInputSchema = z.object({ message: z.string().min(1).max(5000) });
export type GitCommitInput = z.infer<typeof GitCommitInputSchema>;

export const GitPushInputSchema = z.object({
  remote: z.string().min(1).max(200).optional(),
  branch: z.string().min(1).max(200).optional(),
});
export type GitPushInput = z.infer<typeof GitPushInputSchema>;

export const GitPushResultSchema = z.object({
  ok: z.boolean(),
  remote: z.string(),
  branch: z.string(),
  output: z.string(),
});
export type GitPushResult = z.infer<typeof GitPushResultSchema>;

export const GitCommitResultSchema = z.object({
  hash: z.string(),
  message: z.string(),
  status: GitStatusSchema,
});
export type GitCommitResult = z.infer<typeof GitCommitResultSchema>;

// ---- Unified MCP Gateway (Phase T1 blueprint) ----

export const McpTransportSchema = z.enum(["stdio", "http"]);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpScopeSchema = z.enum(["global", "project"]);
export type McpScope = z.infer<typeof McpScopeSchema>;

/**
 * Persisted MCP server definition. Raw secret env values are NEVER stored in
 * SQLite or returned by the API — `envNames` contains key names only; values
 * live exclusively in SecretStore under `mcp:<serverId>:env:<KEY>`.
 */
export const McpAuthKindSchema = z.enum([
  "oauth_auto",
  "oauth_manual",
  "api_key",
  "local_creds",
  "none",
]);
export type McpAuthKind = z.infer<typeof McpAuthKindSchema>;

export const McpOauthHealthStateSchema = z.enum([
  "not_connected",
  "configured",
  "connected",
  "expiring_soon",
  "expired",
  "needs_reauth",
]);
export type McpOauthHealthState = z.infer<typeof McpOauthHealthStateSchema>;

export const McpServerRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  name: z.string(),
  transport: McpTransportSchema,
  command: z.string().nullable(),
  args: z.array(z.string()),
  url: z.string().nullable(),
  envNames: z.array(z.string()),
  enabled: z.boolean(),
  scope: McpScopeSchema,
  projectId: z.string().nullable(),
  builtinId: z.string().nullable(),
  headerNames: z.array(z.string()).default([]),
  oauthClientId: z.string().nullable().default(null),
  oauthScopes: z.array(z.string()).default([]),
  oauthAuthUrl: z.string().nullable().default(null),
  oauthTokenUrl: z.string().nullable().default(null),
  oauthConnected: z.boolean().default(false),
  oauthIssuer: z.string().nullable().default(null),
  oauthRegistrationUrl: z.string().nullable().default(null),
  oauthRevocationUrl: z.string().nullable().default(null),
  oauthResourceUrl: z.string().nullable().default(null),
  oauthLastError: z.string().nullable().default(null),
  oauthLastTestedAt: z.number().nullable().default(null),
  lastToolCount: z.number().int().nonnegative().nullable().default(null),
  allowedTools: z.array(z.string()).nullable().default(null),
  deniedTools: z.array(z.string()).default([]),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type McpServerRecord = z.infer<typeof McpServerRecordSchema>;

export const CreateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  transport: McpTransportSchema,
  command: z.string().trim().min(1).max(1024).nullable().optional(),
  args: z.array(z.string().max(4096)).max(100).optional(),
  url: z.string().trim().min(1).max(2048).nullable().optional(),
  envNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  /** Write-only secret values stored in SecretStore; never persisted in SQLite. */
  envValues: z.record(z.string().min(1).max(128), z.string().max(16_384)).optional(),
  headerNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  headerValues: z.record(z.string().min(1).max(128), z.string().max(16_384)).optional(),
  oauthClientId: z.string().trim().min(1).max(512).nullable().optional(),
  oauthClientSecret: z.string().max(16_384).optional(),
  oauthScopes: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  oauthAuthUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  oauthTokenUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  allowedTools: z.array(z.string().trim().min(1).max(200)).max(500).nullable().optional(),
  deniedTools: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  enabled: z.boolean().optional(),
  scope: McpScopeSchema.optional(),
  projectId: z.string().min(1).nullable().optional(),
});
export type CreateMcpServerInput = z.infer<typeof CreateMcpServerSchema>;

export const PatchMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  transport: McpTransportSchema.optional(),
  command: z.string().trim().min(1).max(1024).nullable().optional(),
  args: z.array(z.string().max(4096)).max(100).optional(),
  url: z.string().trim().min(1).max(2048).nullable().optional(),
  envNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  /** Write-only secret values stored in SecretStore (empty string deletes a ref). */
  envValues: z.record(z.string().min(1).max(128), z.string().max(16_384)).optional(),
  headerNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  headerValues: z.record(z.string().min(1).max(128), z.string().max(16_384)).optional(),
  oauthClientId: z.string().trim().min(1).max(512).nullable().optional(),
  oauthClientSecret: z.string().max(16_384).optional(),
  oauthScopes: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  oauthAuthUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  oauthTokenUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  allowedTools: z.array(z.string().trim().min(1).max(200)).max(500).nullable().optional(),
  deniedTools: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  enabled: z.boolean().optional(),
  scope: McpScopeSchema.optional(),
  projectId: z.string().min(1).nullable().optional(),
});
export type PatchMcpServerInput = z.infer<typeof PatchMcpServerSchema>;

export const McpGatewayServerEntrySchema = z.union([
  z.object({
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);
export type McpGatewayServerEntry = z.infer<typeof McpGatewayServerEntrySchema>;

export const McpGatewayConfigSchema = z.object({
  mcpServers: z.record(z.string(), McpGatewayServerEntrySchema),
});
export type McpGatewayConfig = z.infer<typeof McpGatewayConfigSchema>;

export const McpDiscoveredToolSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
});
export type McpDiscoveredTool = z.infer<typeof McpDiscoveredToolSchema>;

export const McpServerTestResultSchema = z.object({
  ok: z.boolean(),
  serverId: z.string(),
  name: z.string(),
  toolCount: z.number().int().nonnegative().nullable(),
  tools: z.array(McpDiscoveredToolSchema),
  error: z.string().nullable(),
  durationMs: z.number().nonnegative(),
});
export type McpServerTestResult = z.infer<typeof McpServerTestResultSchema>;

// ---- Persistent Project Memory (Phase T3 blueprint §2.2) ----

export const MemoryScopeSchema = z.enum(["project", "global"]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const ProjectMemoryRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  scope: MemoryScopeSchema,
  projectId: z.string().nullable(),
  title: z.string(),
  summary: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  sourceThreadId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ProjectMemoryRecord = z.infer<typeof ProjectMemoryRecordSchema>;

export const CreateMemorySchema = z.object({
  scope: MemoryScopeSchema.optional(),
  projectId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(500),
  body: z.string().min(1).max(100_000),
  tags: z.array(z.string().trim().min(1).max(60)).max(32).optional(),
  sourceThreadId: z.string().min(1).nullable().optional(),
});
export type CreateMemoryInput = z.infer<typeof CreateMemorySchema>;

export const PatchMemorySchema = z.object({
  scope: MemoryScopeSchema.optional(),
  projectId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().min(1).max(500).optional(),
  body: z.string().min(1).max(100_000).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(32).optional(),
});
export type PatchMemoryInput = z.infer<typeof PatchMemorySchema>;

// ---- Phase T4-T7: Tools, Connections, Secrets, DB, Services & Scheduler ----

export const McpPresetRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  transport: McpTransportSchema,
  command: z.string().nullable(),
  args: z.array(z.string()),
  url: z.string().nullable(),
  envNames: z.array(z.string()),
  headerNames: z.array(z.string()),
  docsUrl: z.string().nullable(),
  authKind: McpAuthKindSchema.default("none"),
  oauthScopes: z.array(z.string()).default([]),
  oauthNotes: z.string().nullable().default(null),
});
export type McpPresetRecord = z.infer<typeof McpPresetRecordSchema>;

export const McpImportSourceSchema = z.enum(["claude", "codex", "gemini", "opencode"]);
export type McpImportSource = z.infer<typeof McpImportSourceSchema>;

export const McpImportCandidateSchema = z.object({
  source: McpImportSourceSchema,
  name: z.string().trim().min(1).max(120),
  transport: McpTransportSchema,
  command: z.string().nullable().default(null),
  args: z.array(z.string()).default([]),
  url: z.string().nullable().default(null),
  envNames: z.array(z.string()).default([]),
  headerNames: z.array(z.string()).default([]),
  alreadyExists: z.boolean().default(false),
});
export type McpImportCandidate = z.infer<typeof McpImportCandidateSchema>;

export const McpImportApplySchema = z.object({
  candidates: z.array(McpImportCandidateSchema).max(100),
});
export type McpImportApplyInput = z.infer<typeof McpImportApplySchema>;

export const McpExposeStatusSchema = z.object({
  enabled: z.boolean(),
  url: z.string(),
  toolCount: z.number().int().nonnegative(),
  tokenConfigured: z.boolean(),
});
export type McpExposeStatus = z.infer<typeof McpExposeStatusSchema>;

export const McpOauthStatusInputSchema = z.object({
  connected: z.boolean().optional(),
  oauthConnected: z.boolean().optional(),
  test: z.boolean().optional(),
});
export type McpOauthStatusInput = z.infer<typeof McpOauthStatusInputSchema>;

export const SecretTargetScopeSchema = z.enum(["mcp_env", "mcp_header", "global", "database", "project"]);
export type SecretTargetScope = z.infer<typeof SecretTargetScopeSchema>;

export const SecretRequestStatusSchema = z.enum(["pending", "fulfilled", "cancelled"]);
export type SecretRequestStatus = z.infer<typeof SecretRequestStatusSchema>;

export const SecretRequestRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  threadId: z.string().nullable(),
  label: z.string(),
  reason: z.string(),
  envName: z.string().nullable(),
  targetScope: SecretTargetScopeSchema,
  targetId: z.string().nullable(),
  status: SecretRequestStatusSchema,
  createdAt: z.number(),
  resolvedAt: z.number().nullable(),
});
export type SecretRequestRecord = z.infer<typeof SecretRequestRecordSchema>;

export const CreateSecretRequestSchema = z.object({
  actorId: z.string().min(1).optional(),
  threadId: z.string().min(1).nullable().optional(),
  label: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(2000),
  envName: z.string().trim().min(1).max(128).nullable().optional(),
  targetScope: SecretTargetScopeSchema,
  targetId: z.string().min(1).nullable().optional(),
});
export type CreateSecretRequestInput = z.infer<typeof CreateSecretRequestSchema>;

export const FulfillSecretRequestSchema = z.object({
  value: z.string().min(1).max(16_384),
});
export type FulfillSecretRequestInput = z.infer<typeof FulfillSecretRequestSchema>;

export const SshHostRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  label: z.string(),
  alias: z.string().nullable(),
  hostname: z.string(),
  user: z.string().nullable(),
  port: z.number().int(),
  identityNote: z.string().nullable(),
  remoteRuntimeDir: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type SshHostRecord = z.infer<typeof SshHostRecordSchema>;

export const CreateSshHostSchema = z.object({
  actorId: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(200),
  alias: z.string().trim().min(1).max(200).nullable().optional(),
  hostname: z.string().trim().min(1).max(512),
  user: z.string().trim().min(1).max(200).nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  identityNote: z.string().trim().max(1000).nullable().optional(),
  remoteRuntimeDir: z.string().trim().min(1).max(1024).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type CreateSshHostInput = z.infer<typeof CreateSshHostSchema>;

export const PatchSshHostSchema = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  alias: z.string().trim().min(1).max(200).nullable().optional(),
  hostname: z.string().trim().min(1).max(512).optional(),
  user: z.string().trim().min(1).max(200).nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  identityNote: z.string().trim().max(1000).nullable().optional(),
  remoteRuntimeDir: z.string().trim().min(1).max(1024).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type PatchSshHostInput = z.infer<typeof PatchSshHostSchema>;

export const SshConfigAliasSchema = z.object({
  alias: z.string(),
  hostname: z.string().nullable(),
  user: z.string().nullable(),
  port: z.number().int().nullable(),
});
export type SshConfigAlias = z.infer<typeof SshConfigAliasSchema>;

export const SshTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  hostname: z.string().nullable(),
  error: z.string().nullable(),
});
export type SshTestResult = z.infer<typeof SshTestResultSchema>;

export const SshExecInputSchema = z.object({
  command: z.string().trim().min(1).max(200),
  args: z.array(z.string().max(2048)).max(64).optional(),
  timeoutMs: z.number().int().min(100).max(120_000).optional(),
});
export type SshExecInput = z.infer<typeof SshExecInputSchema>;

export const TailscaleSelfSchema = z.object({
  name: z.string(),
  dnsName: z.string().nullable(),
  ips: z.array(z.string()),
});
export type TailscaleSelf = z.infer<typeof TailscaleSelfSchema>;

export const TailscalePeerSchema = z.object({
  name: z.string(),
  dnsName: z.string().nullable(),
  ips: z.array(z.string()),
  online: z.boolean(),
  os: z.string().nullable(),
});
export type TailscalePeer = z.infer<typeof TailscalePeerSchema>;

export const TailscaleStatusSchema = z.object({
  installed: z.boolean(),
  loggedIn: z.boolean(),
  self: TailscaleSelfSchema.nullable(),
  peers: z.array(TailscalePeerSchema),
  serveUrl: z.string().nullable(),
  error: z.string().nullable(),
});
export type TailscaleStatus = z.infer<typeof TailscaleStatusSchema>;

export const TailscaleServeInputSchema = z.object({
  port: z.number().int().min(1).max(65535).optional(),
  /**
   * Optional HTTPS listener port for `tailscale serve --https=<port>`.
   * Omitted → tailscale's default 443. Use 8443 to keep existing :443 routes
   * (e.g. /pvvault) untouched.
   */
  httpsPort: z.number().int().min(1).max(65535).optional(),
  confirm: z.literal(true),
});
export type TailscaleServeInput = z.infer<typeof TailscaleServeInputSchema>;

/** Optional body for `POST /api/connections/tailscale/serve/off`. */
export const TailscaleServeOffInputSchema = z.object({
  /** When set, removes only this HTTPS port's mapping (`--https=<port> off`). */
  httpsPort: z.number().int().min(1).max(65535).optional(),
});
export type TailscaleServeOffInput = z.infer<typeof TailscaleServeOffInputSchema>;

export const DbConnectionEngineSchema = z.enum(["sqlite", "postgres", "mysql"]);
export type DbConnectionEngine = z.infer<typeof DbConnectionEngineSchema>;

export const DbConnectionRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  label: z.string(),
  engine: DbConnectionEngineSchema,
  host: z.string().nullable(),
  port: z.number().int().nullable(),
  databaseName: z.string().nullable(),
  filePath: z.string().nullable(),
  sslMode: z.string().nullable(),
  hasSecret: z.boolean(),
  readOnly: z.literal(true),
  enabled: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type DbConnectionRecord = z.infer<typeof DbConnectionRecordSchema>;

export const CreateDbConnectionSchema = z.object({
  actorId: z.string().min(1).optional(),
  projectId: z.string().min(1).nullable().optional(),
  label: z.string().trim().min(1).max(200),
  engine: DbConnectionEngineSchema,
  host: z.string().trim().min(1).max(512).nullable().optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  databaseName: z.string().trim().min(1).max(256).nullable().optional(),
  filePath: z.string().trim().min(1).max(2048).nullable().optional(),
  sslMode: z.string().trim().min(1).max(64).nullable().optional(),
  secretValue: z.string().max(16_384).optional(),
  enabled: z.boolean().optional(),
});
export type CreateDbConnectionInput = z.infer<typeof CreateDbConnectionSchema>;

export const PatchDbConnectionSchema = z.object({
  projectId: z.string().min(1).nullable().optional(),
  label: z.string().trim().min(1).max(200).optional(),
  engine: DbConnectionEngineSchema.optional(),
  host: z.string().trim().min(1).max(512).nullable().optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  databaseName: z.string().trim().min(1).max(256).nullable().optional(),
  filePath: z.string().trim().min(1).max(2048).nullable().optional(),
  sslMode: z.string().trim().min(1).max(64).nullable().optional(),
  secretValue: z.string().max(16_384).optional(),
  enabled: z.boolean().optional(),
});
export type PatchDbConnectionInput = z.infer<typeof PatchDbConnectionSchema>;

export const DbTestResultSchema = z.object({
  ok: z.boolean(),
  engine: DbConnectionEngineSchema,
  status: z.enum(["connected", "driver_not_installed", "error"]),
  tables: z.array(z.string()).optional(),
  error: z.string().nullable(),
  latencyMs: z.number().nonnegative(),
});
export type DbTestResult = z.infer<typeof DbTestResultSchema>;

export const ServiceStatusSchema = z.enum(["stopped", "running", "errored"]);
export type ServiceStatus = z.infer<typeof ServiceStatusSchema>;

export const ServiceInstanceRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  cwd: z.string().nullable(),
  port: z.number().int().nullable(),
  autoRestart: z.boolean(),
  status: ServiceStatusSchema,
  pid: z.number().int().nullable(),
  lastExitCode: z.number().int().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ServiceInstanceRecord = z.infer<typeof ServiceInstanceRecordSchema>;

export const CreateServiceInstanceSchema = z.object({
  actorId: z.string().min(1).optional(),
  projectId: z.string().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  command: z.string().trim().min(1).max(1024),
  args: z.array(z.string().max(4096)).max(100).optional(),
  cwd: z.string().trim().min(1).max(2048).nullable().optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  autoRestart: z.boolean().optional(),
});
export type CreateServiceInstanceInput = z.infer<typeof CreateServiceInstanceSchema>;

export const PatchServiceInstanceSchema = z.object({
  projectId: z.string().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  command: z.string().trim().min(1).max(1024).optional(),
  args: z.array(z.string().max(4096)).max(100).optional(),
  cwd: z.string().trim().min(1).max(2048).nullable().optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  autoRestart: z.boolean().optional(),
});
export type PatchServiceInstanceInput = z.infer<typeof PatchServiceInstanceSchema>;

export const ScheduledTaskStatusSchema = z.enum(["ok", "error"]);
export type ScheduledTaskStatus = z.infer<typeof ScheduledTaskStatusSchema>;

export const ScheduledTaskRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  name: z.string(),
  prompt: z.string(),
  cronExpression: z.string().nullable(),
  runAt: z.number().int().nullable(),
  enabled: z.boolean(),
  lastRunAt: z.number().int().nullable(),
  lastStatus: ScheduledTaskStatusSchema.nullable(),
  lastError: z.string().nullable(),
  nextRunAt: z.number().int().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ScheduledTaskRecord = z.infer<typeof ScheduledTaskRecordSchema>;

export const CreateScheduledTaskSchema = z
  .object({
    actorId: z.string().min(1).optional(),
    projectId: z.string().min(1).nullable().optional(),
    threadId: z.string().min(1).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    prompt: z.string().trim().min(1).max(100_000),
    cronExpression: z.string().trim().min(1).max(120).nullable().optional(),
    runAt: z.number().int().nonnegative().nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const hasCron = typeof value.cronExpression === "string" && value.cronExpression.trim().length > 0;
    const hasRunAt = typeof value.runAt === "number";
    if (hasCron === hasRunAt) {
      ctx.addIssue({
        code: "custom",
        message: "Exactly one of cronExpression or runAt is required",
      });
    }
  });
export type CreateScheduledTaskInput = z.infer<typeof CreateScheduledTaskSchema>;

export const PatchScheduledTaskSchema = z
  .object({
    projectId: z.string().min(1).nullable().optional(),
    threadId: z.string().min(1).nullable().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    prompt: z.string().trim().min(1).max(100_000).optional(),
    cronExpression: z.string().trim().min(1).max(120).nullable().optional(),
    runAt: z.number().int().nonnegative().nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (typeof value.cronExpression === "string" && value.cronExpression.trim().length > 0 && typeof value.runAt === "number") {
      ctx.addIssue({
        code: "custom",
        message: "cronExpression and runAt are mutually exclusive",
      });
    }
  });
export type PatchScheduledTaskInput = z.infer<typeof PatchScheduledTaskSchema>;

export const TerminalSessionRecordSchema = z.object({
  id: z.string(),
  termId: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  cols: z.number().int(),
  rows: z.number().int(),
  pid: z.number().int().nullable(),
  alive: z.boolean(),
  exitCode: z.number().int().nullable(),
  createdAt: z.number(),
});
export type TerminalSessionRecord = z.infer<typeof TerminalSessionRecordSchema>;

export const CreateTerminalSchema = z.object({
  termId: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().min(1).nullable().optional(),
  threadId: z.string().min(1).nullable().optional(),
  cwd: z.string().min(1).max(2048).optional(),
  shell: z.string().min(1).max(1024).nullable().optional(),
  cols: z.number().int().min(2).max(500).optional(),
  rows: z.number().int().min(1).max(200).optional(),
});
export type CreateTerminalInput = z.infer<typeof CreateTerminalSchema>;

export const ResizeTerminalSchema = z.object({
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
});
export type ResizeTerminalInput = z.infer<typeof ResizeTerminalSchema>;

export const TerminalInputSchema = z.object({
  data: z.string().max(65_536),
});
export type TerminalInput = z.infer<typeof TerminalInputSchema>;

// ---- Phase T8: Audit log, waitlist, and DB maintenance ----

export const AuditOutcomeSchema = z.enum(["ok", "denied", "error"]);
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

/** Append-only redacted security/ops audit record (`audit_events`). */
export const AuditEventRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  outcome: AuditOutcomeSchema,
  meta: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
});
export type AuditEventRecord = z.infer<typeof AuditEventRecordSchema>;

const WaitlistEmailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const WaitlistSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(254)
    .regex(WaitlistEmailRegex, "invalid email address"),
  source: z.string().trim().min(1).max(64).optional(),
});
export type WaitlistInput = z.infer<typeof WaitlistSchema>;

export const WaitlistSignupRecordSchema = z.object({
  id: z.string(),
  email: z.string(),
  source: z.string(),
  createdAt: z.number(),
});
export type WaitlistSignupRecord = z.infer<typeof WaitlistSignupRecordSchema>;

export const AdminDbBackupInputSchema = z.object({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "invalid backup filename")
    .optional(),
  overwrite: z.boolean().optional(),
});
export type AdminDbBackupInput = z.infer<typeof AdminDbBackupInputSchema>;

export const AdminDbPruneInputSchema = z.object({
  maxAuditRows: z.number().int().nonnegative().optional(),
  maxAuditAgeDays: z.number().nonnegative().optional(),
  maxResolvedSecretAgeDays: z.number().nonnegative().optional(),
});
export type AdminDbPruneInput = z.infer<typeof AdminDbPruneInputSchema>;

// ---- Phase T9: Mesh / OAuth / PR watches / Plugins / Thread overrides / API requests / Test runs ----

export const MeshModeSchema = z.enum(["local_only", "tailscale_saas", "headscale_self_hosted"]);
export type MeshMode = z.infer<typeof MeshModeSchema>;

export const HeadscaleSubmodeSchema = z.enum(["managed", "external"]);
export type HeadscaleSubmode = z.infer<typeof HeadscaleSubmodeSchema>;

export const MeshSettingsRecordSchema = z.object({
  id: z.string(),
  mode: MeshModeSchema,
  headscaleSubmode: HeadscaleSubmodeSchema,
  loginServerUrl: z.string().nullable(),
  baseDomain: z.string().nullable(),
  embeddedDerpEnabled: z.boolean(),
  derpPort: z.number().int(),
  exposeMcp: z.boolean(),
  updatedAt: z.number(),
});
export type MeshSettingsRecord = z.infer<typeof MeshSettingsRecordSchema>;

export const PutMeshSettingsInputSchema = z.object({
  mode: MeshModeSchema,
  headscaleSubmode: HeadscaleSubmodeSchema.optional(),
  loginServerUrl: z.string().trim().max(2048).nullable().optional(),
  baseDomain: z.string().trim().max(253).nullable().optional(),
  embeddedDerpEnabled: z.boolean().optional(),
  derpPort: z.number().int().min(1).max(65535).optional(),
  exposeMcp: z.boolean().optional(),
});
export type PutMeshSettingsInput = z.infer<typeof PutMeshSettingsInputSchema>;

export const MeshNodeRecordSchema = z.object({
  id: z.string(),
  nodeKey: z.string(),
  name: z.string(),
  dnsName: z.string().nullable(),
  ips: z.array(z.string()),
  userLabel: z.string().nullable(),
  online: z.boolean(),
  lastSeenAt: z.number().nullable(),
  syncedAt: z.number(),
});
export type MeshNodeRecord = z.infer<typeof MeshNodeRecordSchema>;

export const HeadscalePreauthKeyInputSchema = z.object({
  user: z.string().trim().min(1).max(64).optional(),
  reusable: z.boolean().optional(),
  ephemeral: z.boolean().optional(),
  expirationHours: z.number().int().min(1).max(24 * 365).optional(),
});
export type HeadscalePreauthKeyInput = z.infer<typeof HeadscalePreauthKeyInputSchema>;

export const McpOauthClientRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  redirectUris: z.array(z.string()),
  scopes: z.array(z.string()),
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
});
export type McpOauthClientRecord = z.infer<typeof McpOauthClientRecordSchema>;

export const McpOauthTokenKindSchema = z.enum(["access", "refresh"]);
export type McpOauthTokenKind = z.infer<typeof McpOauthTokenKindSchema>;

export const McpOauthTokenRecordSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  tokenHash: z.string(),
  kind: McpOauthTokenKindSchema,
  scopes: z.array(z.string()),
  expiresAt: z.number(),
  revokedAt: z.number().nullable(),
  createdAt: z.number(),
});
export type McpOauthTokenRecord = z.infer<typeof McpOauthTokenRecordSchema>;

export const OauthClientRegistrationSchema = z.object({
  client_name: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  redirect_uris: z.array(z.string().trim().min(1).max(2048)).min(1).max(20),
  scopes: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
  grant_types: z.array(z.string().max(64)).max(10).optional(),
  response_types: z.array(z.string().max(64)).max(10).optional(),
  token_endpoint_auth_method: z.string().max(64).optional(),
});
export type OauthClientRegistrationInput = z.infer<typeof OauthClientRegistrationSchema>;

export const PrWatchUntilStateSchema = z.enum(["checks", "merged"]);
export type PrWatchUntilState = z.infer<typeof PrWatchUntilStateSchema>;

export const PrWatchStatusSchema = z.enum(["watching", "completed", "paused"]);
export type PrWatchStatus = z.infer<typeof PrWatchStatusSchema>;

export const PrWatchRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  threadId: z.string(),
  projectId: z.string().nullable(),
  repository: z.string(),
  prNumber: z.number().int(),
  url: z.string(),
  untilState: PrWatchUntilStateSchema,
  status: PrWatchStatusSchema,
  lastChecksState: z.string().nullable(),
  lastReviewCount: z.number().int(),
  lastCommentCount: z.number().int(),
  lastMergeable: z.string().nullable(),
  lastPrState: z.string().nullable(),
  lastCheckedAt: z.number().nullable(),
  pollIntervalMs: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type PrWatchRecord = z.infer<typeof PrWatchRecordSchema>;

export const CreatePrWatchInputSchema = z.object({
  threadId: z.string().trim().min(1).max(128),
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
  repository: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository must be owner/name"),
  prNumber: z.number().int().min(1).max(10_000_000),
  untilState: PrWatchUntilStateSchema.optional(),
  pollIntervalMs: z.number().int().min(15_000).max(600_000).optional(),
});
export type CreatePrWatchInput = z.infer<typeof CreatePrWatchInputSchema>;

export const PluginSourceTypeSchema = z.enum(["local", "git", "marketplace"]);
export type PluginSourceType = z.infer<typeof PluginSourceTypeSchema>;

export const PluginTrustLevelSchema = z.enum(["declarative", "code"]);
export type PluginTrustLevel = z.infer<typeof PluginTrustLevelSchema>;

export const InstalledPluginRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  sourceType: PluginSourceTypeSchema,
  sourceRef: z.string(),
  installPath: z.string(),
  manifest: z.record(z.string(), z.unknown()),
  trustLevel: PluginTrustLevelSchema,
  permissions: z.array(z.string()),
  enabled: z.boolean(),
  approved: z.boolean(),
  installedAt: z.number(),
  updatedAt: z.number(),
});
export type InstalledPluginRecord = z.infer<typeof InstalledPluginRecordSchema>;

export const InstallPluginInputSchema = z.object({
  sourceType: PluginSourceTypeSchema,
  sourceRef: z.string().trim().min(1).max(2048),
  pluginId: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1).max(120).optional(),
});
export type InstallPluginInput = z.infer<typeof InstallPluginInputSchema>;

export const PluginMarketplaceRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  indexUrl: z.string(),
  enabled: z.boolean(),
  lastSyncedAt: z.number().nullable(),
  createdAt: z.number(),
});
export type PluginMarketplaceRecord = z.infer<typeof PluginMarketplaceRecordSchema>;

export const CreatePluginMarketplaceInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  indexUrl: z.string().trim().min(1).max(2048),
});
export type CreatePluginMarketplaceInput = z.infer<typeof CreatePluginMarketplaceInputSchema>;

export const ThreadMcpOverrideRecordSchema = z.object({
  threadId: z.string(),
  serverId: z.string(),
  enabled: z.boolean().nullable(),
  allowedTools: z.array(z.string()).nullable(),
  deniedTools: z.array(z.string()).nullable(),
  updatedAt: z.number(),
});
export type ThreadMcpOverrideRecord = z.infer<typeof ThreadMcpOverrideRecordSchema>;

export const PutThreadMcpOverrideInputSchema = z.object({
  enabled: z.boolean().nullable().optional(),
  allowedTools: z.array(z.string().trim().min(1).max(256)).max(500).nullable().optional(),
  deniedTools: z.array(z.string().trim().min(1).max(256)).max(500).nullable().optional(),
});
export type PutThreadMcpOverrideInput = z.infer<typeof PutThreadMcpOverrideInputSchema>;

export const ApiCollectionRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ApiCollectionRecord = z.infer<typeof ApiCollectionRecordSchema>;

export const CreateApiCollectionInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
});
export type CreateApiCollectionInput = z.infer<typeof CreateApiCollectionInputSchema>;

export const PatchApiCollectionInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
});
export type PatchApiCollectionInput = z.infer<typeof PatchApiCollectionInputSchema>;

export const ApiHttpMethodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
export type ApiHttpMethod = z.infer<typeof ApiHttpMethodSchema>;

export const ApiRequestHeaderSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, "invalid header name"),
    value: z.string().max(4096).optional(),
    secretRef: z.string().trim().min(1).max(256).optional(),
  })
  .superRefine((header, ctx) => {
    if (header.value === undefined && header.secretRef === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "header requires either value or secretRef",
        path: ["value"],
      });
    }
  });
export type ApiRequestHeader = z.infer<typeof ApiRequestHeaderSchema>;

export const ApiRequestRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  collectionId: z.string().nullable(),
  name: z.string(),
  method: ApiHttpMethodSchema,
  url: z.string(),
  headers: z.array(ApiRequestHeaderSchema),
  body: z.string().nullable(),
  lastStatus: z.number().int().nullable(),
  lastLatencyMs: z.number().int().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ApiRequestRecord = z.infer<typeof ApiRequestRecordSchema>;

export const CreateApiRequestInputSchema = z.object({
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
  collectionId: z.string().trim().min(1).max(128).nullable().optional(),
  name: z.string().trim().min(1).max(160),
  method: ApiHttpMethodSchema.optional(),
  url: z.string().trim().min(1).max(2048),
  headers: z.array(ApiRequestHeaderSchema).max(50).optional(),
  body: z.string().max(512_000).nullable().optional(),
});
export type CreateApiRequestInput = z.infer<typeof CreateApiRequestInputSchema>;

export const PatchApiRequestInputSchema = z.object({
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
  collectionId: z.string().trim().min(1).max(128).nullable().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  method: ApiHttpMethodSchema.optional(),
  url: z.string().trim().min(1).max(2048).optional(),
  headers: z.array(ApiRequestHeaderSchema).max(50).optional(),
  body: z.string().max(512_000).nullable().optional(),
});
export type PatchApiRequestInput = z.infer<typeof PatchApiRequestInputSchema>;

export const RunApiRequestInputSchema = z.object({
  allowRemote: z.boolean().optional(),
  timeoutMs: z.number().int().min(100).max(60_000).optional(),
});
export type RunApiRequestInput = z.infer<typeof RunApiRequestInputSchema>;

export const TestRunKindSchema = z.enum([
  "preview_verify",
  "a11y",
  "playwright",
  "checks",
  "deploy_smoke",
  "perf",
]);
export type TestRunKind = z.infer<typeof TestRunKindSchema>;

export const TestRunStatusSchema = z.enum(["passed", "failed", "skipped"]);
export type TestRunStatus = z.infer<typeof TestRunStatusSchema>;

export const TestRunRecordSchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  kind: TestRunKindSchema,
  status: TestRunStatusSchema,
  summary: z.record(z.string(), z.unknown()),
  artifactIds: z.array(z.string()),
  durationMs: z.number().int(),
  createdAt: z.number(),
});
export type TestRunRecord = z.infer<typeof TestRunRecordSchema>;

export const RunTestKindInputSchema = z.object({
  kind: TestRunKindSchema,
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
  threadId: z.string().trim().min(1).max(128).nullable().optional(),
  url: z.string().trim().min(1).max(2048).optional(),
  session: z.string().trim().min(1).max(128).optional(),
  script: z.string().max(100_000).optional(),
  check: z.string().trim().max(64).optional(),
  checkBrowser: z.boolean().optional(),
  allowRemote: z.boolean().optional(),
  timeoutMs: z.number().int().min(500).max(300_000).optional(),
});
export type RunTestKindInput = z.infer<typeof RunTestKindInputSchema>;

// ---- Settings → Threads (server-persisted, runtime-enforced) ----

export const SnoozeRuleKindSchema = z.enum(["after_hours", "today_at", "tomorrow_at", "weekday_at"]);
export type SnoozeRuleKind = z.infer<typeof SnoozeRuleKindSchema>;

export const SnoozeRuleSchema = z.object({
  id: z.string().trim().min(1).max(128),
  kind: SnoozeRuleKindSchema,
  hours: z.number().int().min(1).max(168),
  time: z.string().regex(/^\d{2}:\d{2}$/, "time must be HH:MM"),
  weekday: z.number().int().min(0).max(6),
});
export type SnoozeRule = z.infer<typeof SnoozeRuleSchema>;

export const ThreadSettingsSchema = z.object({
  version: z.literal(1).default(1),
  projectStartDir: z.string().max(2048).default(""),
  cloneIntoHostFolders: z.boolean().default(false),
  defaultModel: z.string().max(512).default(""),
  fallbackModel: z.string().max(512).default(""),
  defaultPermissionMode: PermissionModeSchema.default("prompt"),
  defaultWorkspaceMode: WorkspaceModeSchema.default("shared"),
  snoozeOptions: z.array(SnoozeRuleSchema).min(1).max(24),
  resumeAfterUsageLimits: z.boolean().default(false),
  snoozeUntilLimitsReset: z.boolean().default(false),
  autoSettleMerged: z.boolean().default(true),
  autoSettleInactive: z.boolean().default(false),
  autoSettleInactiveDays: z.number().int().min(1).max(365).default(7),
  keepThreadsWithPr: z.boolean().default(true),
  textGenerationModel: z.string().max(512).default(""),
  suggestNextPrompt: z.boolean().default(false),
});
export type ThreadSettings = z.infer<typeof ThreadSettingsSchema>;

export function defaultSnoozeOptions(): SnoozeRule[] {
  return [
    { id: "snooze-1h", kind: "after_hours", hours: 1, time: "09:00", weekday: 1 },
    { id: "snooze-3h", kind: "after_hours", hours: 3, time: "09:00", weekday: 1 },
    { id: "snooze-tomorrow", kind: "tomorrow_at", hours: 1, time: "09:00", weekday: 1 },
  ];
}

export function defaultThreadSettings(): ThreadSettings {
  return {
    version: 1,
    projectStartDir: "",
    cloneIntoHostFolders: false,
    defaultModel: "",
    fallbackModel: "",
    defaultPermissionMode: "prompt",
    defaultWorkspaceMode: "shared",
    snoozeOptions: defaultSnoozeOptions(),
    resumeAfterUsageLimits: false,
    snoozeUntilLimitsReset: false,
    autoSettleMerged: true,
    autoSettleInactive: false,
    autoSettleInactiveDays: 7,
    keepThreadsWithPr: true,
    textGenerationModel: "",
    suggestNextPrompt: false,
  };
}

export const SnoozeThreadInputSchema = z.object({
  until: z.union([z.number().int().positive(), z.literal("indefinitely"), z.null()]),
});
export type SnoozeThreadInput = z.infer<typeof SnoozeThreadInputSchema>;

export const SettleThreadInputSchema = z.object({
  settled: z.boolean(),
});
export type SettleThreadInput = z.infer<typeof SettleThreadInputSchema>;

export const CloneProjectInputSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  baseDir: z.string().trim().max(2048).optional(),
  name: z.string().trim().max(200).optional(),
});
export type CloneProjectInput = z.infer<typeof CloneProjectInputSchema>;

// ---- Priority dev tools: endpoint health monitors (priority-dev-tools blueprint D3) ----

export const HEALTH_MONITOR_INTERVAL_MIN_MS = 10_000;
export const HEALTH_MONITOR_INTERVAL_MAX_MS = 3_600_000;
export const HEALTH_MONITOR_TIMEOUT_MIN_MS = 500;
export const HEALTH_MONITOR_TIMEOUT_MAX_MS = 60_000;

export const HealthMonitorRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  name: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(2048),
  expectedStatus: z.number().int().min(100).max(599),
  intervalMs: z
    .number()
    .int()
    .min(HEALTH_MONITOR_INTERVAL_MIN_MS)
    .max(HEALTH_MONITOR_INTERVAL_MAX_MS),
  timeoutMs: z
    .number()
    .int()
    .min(HEALTH_MONITOR_TIMEOUT_MIN_MS)
    .max(HEALTH_MONITOR_TIMEOUT_MAX_MS),
  enabled: z.boolean(),
  /** Last HTTP status observed; `null` until the first check ran. */
  lastStatus: z.number().int().min(100).max(599).nullable(),
  lastLatencyMs: z.number().int().min(0).nullable(),
  lastOk: z.boolean().nullable(),
  lastError: z.string().max(500).nullable(),
  lastCheckedAt: z.number().int().positive().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type HealthMonitorRecord = z.infer<typeof HealthMonitorRecordSchema>;

export const CreateHealthMonitorSchema = z.object({
  name: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(2048),
  expectedStatus: z.number().int().min(100).max(599).optional(),
  intervalMs: z
    .number()
    .int()
    .min(HEALTH_MONITOR_INTERVAL_MIN_MS)
    .max(HEALTH_MONITOR_INTERVAL_MAX_MS)
    .optional(),
  timeoutMs: z
    .number()
    .int()
    .min(HEALTH_MONITOR_TIMEOUT_MIN_MS)
    .max(HEALTH_MONITOR_TIMEOUT_MAX_MS)
    .optional(),
  enabled: z.boolean().optional(),
  projectId: z.string().trim().min(1).max(128).nullable().optional(),
});
export type CreateHealthMonitorInput = z.infer<typeof CreateHealthMonitorSchema>;

export const PatchHealthMonitorSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    url: z.string().trim().min(1).max(2048).optional(),
    expectedStatus: z.number().int().min(100).max(599).optional(),
    intervalMs: z
      .number()
      .int()
      .min(HEALTH_MONITOR_INTERVAL_MIN_MS)
      .max(HEALTH_MONITOR_INTERVAL_MAX_MS)
      .optional(),
    timeoutMs: z
      .number()
      .int()
      .min(HEALTH_MONITOR_TIMEOUT_MIN_MS)
      .max(HEALTH_MONITOR_TIMEOUT_MAX_MS)
      .optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "at least one field is required" });
export type PatchHealthMonitorInput = z.infer<typeof PatchHealthMonitorSchema>;
