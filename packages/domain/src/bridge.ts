import { z } from "zod";
import { QuotaSnapshotSchema, type HarnessId, type PermissionMode, type ProfileRecord } from "./schemas.js";
import type { NormalizedEvent } from "./events.js";

export interface AuthMethodSpec {
  id: string;
  label: string;
  kind: "api_key" | "oauth_cli";
  envVarOptions?: string[];
  supportsNoBrowser?: boolean;
  /** True when the login flow runs an interactive TUI that requires a real PTY. */
  interactivePty?: boolean;
}

export interface LoginStartOptions {
  noBrowser?: boolean;
  target?: string;
  method?: string;
}

export interface LoginCommandSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export const ProfileDiscoverySchema = z.object({
  // Signed in / credential accepted. May still be unusable (see `error`):
  // an account can authenticate with Google yet fail provider eligibility.
  authenticated: z.boolean(),
  accountLabel: z.string().optional(),
  planLabel: z.string().optional(),
  models: z.array(z.object({ id: z.string(), label: z.string() })),
  quota: QuotaSnapshotSchema.nullable(),
  // Human-readable reason the harness cannot run turns (signed out,
  // provider eligibility failure, CLI error). Never contains secrets.
  error: z.string().optional(),
});
export type ProfileDiscovery = z.infer<typeof ProfileDiscoverySchema>;

/**
 * Explicit per-harness capability flags so the UI never renders controls a
 * harness cannot service (blueprint §3A). Values must be real declarations
 * per bridge — never fabricated.
 */
export interface HarnessCapabilities {
  /** Harness supports user-triggered native compaction (/compact, RPC compact). */
  manualCompaction: boolean;
  /** Harness emits context window fill (used/limit tokens) during turns. */
  contextUsage: boolean;
  /** Harness supports forking a session. */
  fork: boolean;
  /** Harness supports editing/rewinding a prior message. */
  editMessage: boolean;
}

export interface SessionLaunchOptions {
  profile: ProfileRecord;
  resolvedSecrets: Record<string, string>; // injected into child env only, never persisted/logged
  cwd: string;
  model?: string;
  effort?: string;
  resumeSessionId?: string;
  permissionMode: PermissionMode;
  // v1.1 seams (optional, unused in v1.0):
  mcpConfigPath?: string;
  nativeSubagentsDisabled?: boolean;
}

export interface HarnessSession {
  readonly sessionId: string | null;
  sendMessage(text: string): Promise<void>;
  respondPermission(requestId: string, decision: "allow" | "deny"): Promise<void>;
  /** Optional batch responder: approves/denies all pending permission requests. Returns count resolved. */
  respondAllPermissions?(decision: "allow" | "deny"): Promise<number>;
  cancel(): Promise<void>;
  close(): Promise<void>;
  onEvent(listener: (event: NormalizedEvent) => void): () => void;
  /**
   * Triggers the harness's native compaction. Present only when the bridge's
   * capabilities.manualCompaction is true. Emits compaction lifecycle events
   * (started -> completed/failed/cancelled) on the session event stream.
   */
  compact?(): Promise<void>;
  /**
   * Registers a callback fired when the harness assigns a new native session
   * ID (e.g. Pi creates its session file lazily). Returns an unsubscribe.
   * The SessionManager persists the ID immediately so restarts keep context.
   */
  onSessionIdChange?(cb: (id: string) => void): () => void;
  /**
   * Optional line-buffered child stderr listener (used server-side only for
   * honest harness update-notice detection — raw stderr must never reach the
   * timeline or UI).
   */
  onStderrLine?(cb: (line: string) => void): () => void;
  /**
   * Optional attachment-aware send seam. Bridges that support native image
   * metadata may implement this; callers fall back to inline file paths in
   * the message text when absent (so every harness can read the file).
   */
  sendMessageWithAttachments?(text: string, attachments: MessageAttachment[]): Promise<void>;
}

/** Metadata for one uploaded attachment passed to a harness session. */
export interface MessageAttachment {
  /** Exact local filesystem path safe for the agent to read. */
  path: string;
  name: string;
  mimeType: string;
  kind: "image" | "file";
}

export type LoginEvent =
  | { type: "output"; text: string }
  | { type: "url"; url: string }
  | { type: "prompt"; prompt: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string };

export interface LoginFlowHandle {
  readonly loginId: string;
  onEvent(listener: (event: LoginEvent) => void): () => void;
  writeInput(line: string): void;
  wait(): Promise<number>;
  cancel(): Promise<void>;
}

export interface HarnessBridge {
  readonly harnessId: HarnessId;
  readonly displayName: string;
  /** Real, statically-declared capability flags for this harness. */
  capabilities(): HarnessCapabilities;
  authMethods(): AuthMethodSpec[];
  startLogin(profile: ProfileRecord, opts?: LoginStartOptions): LoginFlowHandle;
  /** Optional server-only command spec for interactive PTY login flows. */
  loginCommandSpec?(profile: ProfileRecord, opts?: LoginStartOptions): LoginCommandSpec;
  discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery>;
  openSession(opts: SessionLaunchOptions): Promise<HarnessSession>;
}
