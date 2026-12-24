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

// ---- Open a project in an external app (POST /api/projects/:id/open-in) ----
export const OpenInAppInputSchema = z.object({
  app: z.enum(["vscode", "cursor", "zed", "files"]).default("vscode"),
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
export const LoginStartSchema = z.object({ noBrowser: z.boolean().optional() });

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

export const WorkspaceModeSchema = z.enum(["shared", "worktree"]);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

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
