import { z } from "zod";
import type { HarnessId, PermissionMode, ProfileRecord } from "./schemas.js";
import type { NormalizedEvent } from "./events.js";

export interface AuthMethodSpec {
  id: string;
  label: string;
  kind: "api_key" | "oauth_cli";
  envVarOptions?: string[];
  supportsNoBrowser?: boolean;
}

export const ProfileDiscoverySchema = z.object({
  // Signed in / credential accepted. May still be unusable (see `error`):
  // an account can authenticate with Google yet fail provider eligibility.
  authenticated: z.boolean(),
  accountLabel: z.string().optional(),
  planLabel: z.string().optional(),
  models: z.array(z.object({ id: z.string(), label: z.string() })),
  quota: z
    .object({
      usedPct: z.number(),
      resetsAt: z.string().optional(),
      summary: z.string().optional(),
    })
    .nullable(),
  // Human-readable reason the harness cannot run turns (signed out,
  // provider eligibility failure, CLI error). Never contains secrets.
  error: z.string().optional(),
});
export type ProfileDiscovery = z.infer<typeof ProfileDiscoverySchema>;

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
  cancel(): Promise<void>;
  close(): Promise<void>;
  onEvent(listener: (event: NormalizedEvent) => void): () => void;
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
  authMethods(): AuthMethodSpec[];
  startLogin(profile: ProfileRecord, opts?: { noBrowser?: boolean }): LoginFlowHandle;
  discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery>;
  openSession(opts: SessionLaunchOptions): Promise<HarnessSession>;
}
