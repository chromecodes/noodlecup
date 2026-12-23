import type {
  BrowserDriverSource,
  BrowserExtensionPairResult,
  BrowserExtensionStatus,
  BrowserNavigateInput,
  BrowserPolicy,
  BrowserRecipe,
  BrowserSessionState,
  BrowserTabInfo,
  BrowserTakeoverEvent,
  BrowserUsageSummary,
  CreateBrowserRecipeInput,
  CreateNoteInput,
  CreateProfileInput,
  CreateProjectInput,
  CreateThreadInput,
  FsEntry,
  FsListResponse,
  FsMkdirInput,
  GitStatus,
  NoteRecord,
  OpenInAppInput,
  PatchNoteInput,
  PatchProfileInput,
  PatchProjectInput,
  PatchThreadInput,
  ProfileDiscovery,
  ProfileRecord,
  ProjectGitDiff,
  ProjectGitInfo,
  ProjectGitBranches,
  ProjectRecord,
  ThreadEventRecord,
  ThreadRecord,
  ThreadStats,
  UpdateBrowserRecipeInput,
  VaultFile,
  VaultSource,
  VaultTreeNode,
} from "@noodlecup/domain";

export interface HarnessCapabilities {
  manualCompaction: boolean;
  contextUsage: boolean;
  fork: boolean;
  editMessage: boolean;
}

export interface HarnessInfo {
  harnessId: string;
  displayName: string;
  capabilities: HarnessCapabilities;
  authMethods: Array<{ id: string; label: string; kind: string; envVarOptions?: string[]; supportsNoBrowser?: boolean }>;
}

export interface ThreadContext {
  profileId: string;
  harnessSessionId: string | null;
  usedTokens: number | null;
  limitTokens: number | null;
  usedPct: number | null;
  /** True when usage/limit are estimated (model window + ~4 chars/token), not harness-reported. */
  estimated?: boolean;
  lastCompactedAt: number | null;
  capabilities: HarnessCapabilities;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    public readonly bodyText: string,
    public readonly json: Record<string, unknown> | null,
  ) {
    super(`API ${path} failed (${status}): ${bodyText}`);
    this.name = "ApiError";
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
    throw new ApiError(res.status, `${method} ${path}`, text, json);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  harnesses: () => req<HarnessInfo[]>("GET", "/api/harnesses"),
  health: () => req<{ ok: boolean; secretBackend: string }>("GET", "/api/health"),
  projects: () => req<ProjectRecord[]>("GET", "/api/projects"),
  createProject: (b: CreateProjectInput) => req<ProjectRecord>("POST", "/api/projects", b),
  patchProject: (id: string, b: PatchProjectInput) => req<ProjectRecord>("PATCH", `/api/projects/${id}`, b),
  deleteProject: (id: string) => req<void>("DELETE", `/api/projects/${id}`),
  projectGit: (id: string) => req<ProjectGitInfo>("GET", `/api/projects/${id}/git`),
  /** Working-tree diff: per-file counts + bounded patches (huge diffs truncate). */
  projectGitDiff: (projectId: string) =>
    req<ProjectGitDiff>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/diff`),
  /** Launch VS Code / Cursor / Zed / the OS file manager on the project root. */
  openProjectInApp: (projectId: string, app: OpenInAppInput["app"]) =>
    req<{ ok: true; app: OpenInAppInput["app"] }>("POST", `/api/projects/${encodeURIComponent(projectId)}/open-in`, { app }),
  /** Local git branches + current HEAD for a project root (non-git roots are fine). */
  projectBranches: (projectId: string) =>
    req<ProjectGitBranches>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/branches`),
  /** Full git state: branch, dirty summary, ahead/behind, worktree, branches. */
  projectGitStatus: (projectId: string) =>
    req<GitStatus>("GET", `/api/projects/${encodeURIComponent(projectId)}/git/status`),
  /** Switch branches; rejects a dirty working tree with 409. Returns fresh status. */
  checkoutProjectBranch: (projectId: string, branch: string) =>
    req<GitStatus>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/checkout`, { branch }),
  /** Create a local branch (checked out by default). Returns fresh status. */
  createProjectBranch: (projectId: string, name: string, checkout = true) =>
    req<GitStatus>("POST", `/api/projects/${encodeURIComponent(projectId)}/git/branches`, { name, checkout }),
  fsList: (path?: string, showHidden = false) =>
    req<FsListResponse>("GET", `/api/fs/list?path=${encodeURIComponent(path ?? "")}&showHidden=${showHidden ? 1 : 0}`),
  fsMkdir: (b: FsMkdirInput) => req<FsEntry>("POST", "/api/fs/mkdir", b),
  profiles: () => req<ProfileRecord[]>("GET", "/api/profiles"),
  createProfile: (b: CreateProfileInput) => req<ProfileRecord>("POST", "/api/profiles", b),
  patchProfile: (id: string, b: PatchProfileInput) => req<ProfileRecord>("PATCH", `/api/profiles/${id}`, b),
  deleteProfile: (id: string, cascade = false) =>
    req<void>("DELETE", cascade ? `/api/profiles/${id}?cascade=true` : `/api/profiles/${id}`),
  setSecret: (id: string, secret: string) => req<{ ok: true }>("POST", `/api/profiles/${id}/secret`, { secret }),
  startLogin: (id: string, noBrowser?: boolean) => req<{ loginId: string }>("POST", `/api/profiles/${id}/login`, { noBrowser }),
  discover: (id: string) => req<ProfileDiscovery>("POST", `/api/profiles/${id}/discover`, {}),
  threads: (projectId?: string) => req<ThreadRecord[]>("GET", projectId ? `/api/threads?projectId=${encodeURIComponent(projectId)}` : "/api/threads"),
  thread: (id: string) => req<ThreadRecord>("GET", `/api/threads/${encodeURIComponent(id)}`),
  /** `projectId: null` (or omitted) creates a projectless thread; `branchName` is optional. */
  createThread: (b: CreateThreadInput) => req<ThreadRecord>("POST", "/api/threads", b),
  patchThread: (id: string, b: PatchThreadInput) => req<ThreadRecord>("PATCH", `/api/threads/${id}`, b),
  deleteThread: (id: string) => req<void>("DELETE", `/api/threads/${id}`),
  regenerateThreadTitle: (id: string) => req<ThreadRecord>("POST", `/api/threads/${id}/regenerate-title`, {}),
  forkThread: (threadId: string, upToSeq: number, title?: string) =>
    req<ThreadRecord>("POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq, ...(title ? { title } : {}) }),
  threadStats: (id: string) => req<ThreadStats>("GET", `/api/threads/${id}/stats`),
  events: (threadId: string, afterSeq = 0) => req<ThreadEventRecord[]>("GET", `/api/threads/${threadId}/events?afterSeq=${afterSeq}`),
  sendMessage: (threadId: string, text: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/messages`, { text }),
  cancel: (threadId: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/cancel`, {}),
  permission: (threadId: string, reqId: string, decision: "allow" | "deny") =>
    req<{ ok: true }>("POST", `/api/threads/${threadId}/permissions/${encodeURIComponent(reqId)}`, { decision }),
  threadContext: (threadId: string) => req<ThreadContext>("GET", `/api/threads/${threadId}/context`),
  compactThread: (threadId: string) => req<{ ok: true }>("POST", `/api/threads/${threadId}/compact`, {}),
  resetThreadContext: (threadId: string, withHandoff = false) =>
    req<{ ok: true }>("POST", `/api/threads/${threadId}/reset-context`, { withHandoff }),

  // ---- Live browser agent (browser-agent blueprint §4) ----
  /** Full live-session state; never launches a browser (empty tabs = none yet). */
  browserState: (session = "default") =>
    req<BrowserSessionState>("GET", `/api/browser/tabs?session=${encodeURIComponent(session)}`),
  /** Policy-guarded open; launches the isolated agent browser on demand. */
  browserOpen: (url: string, session = "default", newTab = false) =>
    req<{ session: string; tab: BrowserTabInfo }>("POST", "/api/browser/open", { url, session, newTab }),
  browserNavigate: (input: BrowserNavigateInput) =>
    req<{ session: string; tab: BrowserTabInfo }>("POST", "/api/browser/navigate", input),
  browserClose: (tabId?: string, session = "default") =>
    req<void>("POST", "/api/browser/close", { session, ...(tabId !== undefined ? { tabId } : {}) }),
  /** Ends a human Take Over (paused flag clears, watchers are told). */
  browserResumeTakeover: (session = "default") =>
    req<{ ok: true; session: string; paused: false }>("POST", "/api/browser/takeover/resume", { session }),
  /** Apply a viewport preset (mobile = 390x844 @2x + touch emulation). */
  browserSetViewport: (input: {
    session?: string;
    tabId?: string;
    mode: "desktop" | "mobile" | "fullscreen";
    width?: number;
    height?: number;
  }) => req<{ ok: true; session: string; mode: string }>("POST", "/api/browser/viewport", input),
  /** Per-project (or "default" live-session) domain/SSRF policy. */
  browserPolicy: (projectId: string) =>
    req<BrowserPolicy>("GET", `/api/projects/${encodeURIComponent(projectId)}/browser-policy`),
  setBrowserPolicy: (projectId: string, policy: BrowserPolicy) =>
    req<BrowserPolicy>("PUT", `/api/projects/${encodeURIComponent(projectId)}/browser-policy`, policy),

  // ---- Browser Agent Phase 4: usage, saved recipes, extension bridge ----
  /** Current-process browser-agent counters (reset on server restart). */
  browserUsage: () => req<BrowserUsageSummary>("GET", "/api/browser/usage"),
  /** Saved recipes for a project (project-scoped first, then global). */
  browserRecipes: (projectId?: string | null) =>
    req<BrowserRecipe[]>(
      "GET",
      projectId ? `/api/browser/recipes?projectId=${encodeURIComponent(projectId)}` : "/api/browser/recipes",
    ),
  createBrowserRecipe: (b: CreateBrowserRecipeInput) =>
    req<BrowserRecipe>("POST", "/api/browser/recipes", b),
  patchBrowserRecipe: (id: string, b: UpdateBrowserRecipeInput) =>
    req<BrowserRecipe>("PATCH", `/api/browser/recipes/${encodeURIComponent(id)}`, b),
  deleteBrowserRecipe: (id: string) =>
    req<void>("DELETE", `/api/browser/recipes/${encodeURIComponent(id)}`),
  /** Extension bridge status — never includes the pairing token itself. */
  extensionStatus: () => req<BrowserExtensionStatus>("GET", "/api/browser/extension/status"),
  /** One-time loopback pairing token for the MV3 extension (5-minute TTL). */
  extensionPair: () => req<BrowserExtensionPairResult>("POST", "/api/browser/extension/pair", {}),
  /** Revoke the pending token and disconnect any active extension. */
  extensionDisconnect: () =>
    req<BrowserExtensionStatus & { ok: true }>("POST", "/api/browser/extension/disconnect", {}),
  /** Switch the browser driver source (managed Chromium vs connected extension). */
  extensionSetDriver: (source: BrowserDriverSource) =>
    req<BrowserExtensionStatus>("POST", "/api/browser/extension/driver", { source }),

  // ---- Notes (Google-Keep-style) ----
  listNotes: (opts: { archived?: boolean | "all"; tag?: string; q?: string; projectId?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.archived !== undefined) params.set("archived", opts.archived === "all" ? "all" : String(opts.archived));
    if (opts.tag) params.set("tag", opts.tag);
    if (opts.q) params.set("q", opts.q);
    if (opts.projectId) params.set("projectId", opts.projectId);
    const qs = params.toString();
    return req<NoteRecord[]>("GET", qs ? `/api/notes?${qs}` : "/api/notes");
  },
  createNote: (b: CreateNoteInput) => req<NoteRecord>("POST", "/api/notes", b),
  patchNote: (id: string, b: PatchNoteInput) => req<NoteRecord>("PATCH", `/api/notes/${encodeURIComponent(id)}`, b),
  deleteNote: (id: string) => req<void>("DELETE", `/api/notes/${encodeURIComponent(id)}`),

  // ---- Vault (Obsidian-style; allowlisted roots enforced server-side) ----
  vaultTree: (source: VaultSource, opts: { projectId?: string; includeArchived?: boolean } = {}) => {
    const params = new URLSearchParams({ source });
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.includeArchived) params.set("includeArchived", "1");
    return req<VaultTreeNode>("GET", `/api/vault/tree?${params.toString()}`);
  },
  vaultFile: (source: VaultSource, path: string, projectId?: string) => {
    const params = new URLSearchParams({ source, path });
    if (projectId) params.set("projectId", projectId);
    return req<VaultFile>("GET", `/api/vault/file?${params.toString()}`);
  },
  putVaultFile: (source: VaultSource, path: string, content: string, projectId?: string) =>
    req<VaultFile>("PUT", "/api/vault/file", { source, path, content, ...(projectId ? { projectId } : {}) }),
  archiveVaultFile: (source: VaultSource, path: string, opts: { projectId?: string; confirm?: boolean } = {}) =>
    req<{ source: VaultSource; path: string; originalSource: VaultSource; originalPath: string }>(
      "POST",
      "/api/vault/archive",
      { source, path, ...(opts.projectId ? { projectId: opts.projectId } : {}), ...(opts.confirm ? { confirm: true } : {}) },
    ),
  restoreVaultFile: (path: string, opts: { projectId?: string; confirm?: boolean } = {}) =>
    req<{ source: VaultSource; path: string }>("POST", "/api/vault/restore", {
      path,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.confirm ? { confirm: true } : {}),
    }),
  deleteVaultFile: (source: VaultSource, path: string, opts: { projectId?: string; confirm?: boolean } = {}) => {
    const params = new URLSearchParams({ source, path });
    if (opts.projectId) params.set("projectId", opts.projectId);
    if (opts.confirm) params.set("confirm", "1");
    return req<void>("DELETE", `/api/vault/file?${params.toString()}`);
  },
};

/** Server → client messages streamed on `/ws` for a subscribed browser session. */
export type BrowserWsMessage =
  | { type: "browser_state"; session: string; state: BrowserSessionState }
  | {
      type: "browser_frame";
      session: string;
      seq: number;
      mimeType: string;
      data: string;
      /** Source viewport pixels when the server could decode them. */
      width?: number;
      height?: number;
    }
  | { type: "browser_takeover"; session: string; paused: boolean; request?: BrowserTakeoverEvent }
  | { type: "browser_error"; session: string; error: string };

export function parseQuota(p: ProfileRecord): { usedPct: number; summary?: string } | null {
  if (!p.quotaSnapshotJson) return null;
  try {
    const q = JSON.parse(p.quotaSnapshotJson) as { usedPct?: number; summary?: string };
    return typeof q.usedPct === "number" ? { usedPct: q.usedPct, ...(q.summary ? { summary: q.summary } : {}) } : null;
  } catch { return null; }
}

export function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/ws`;
}
