import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isPlaywrightMcpCommand,
  resolveDesktopCdpUrl,
  resolvePlaywrightMcpArgs,
  sanitizeProfileKey,
} from "@noodlecup/browser";
import type {
  McpDiscoveredTool,
  McpGatewayConfig,
  McpGatewayServerEntry,
  McpServerRecord,
  McpServerTestResult,
  ThreadRecord,
} from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import type { SecretStore } from "../secrets/store.js";
import { preferUnpackedAsarPath } from "./terminal-manager.js";

export const BUILTIN_BROWSER_MCP_ID = "noodlecup-browser";
export const BUILTIN_ORCHESTRATION_MCP_ID = "noodlecup-orchestration";
export const BUILTIN_DEVTOOLS_MCP_ID = "noodlecup-devtools";

const DEFAULT_TEST_TIMEOUT_MS = 10_000;

function resolveFirstExisting(candidates: readonly string[]): string {
  for (const raw of candidates) {
    const candidate = preferUnpackedAsarPath(raw);
    if (existsSync(candidate)) return candidate;
  }
  return preferUnpackedAsarPath(candidates[0]!);
}

export function defaultBrowserMcpCliPath(): string {
  return resolveFirstExisting([
    fileURLToPath(new URL("./browser-mcp-cli.js", import.meta.url)),
    fileURLToPath(new URL("../../../../packages/browser/dist/cli.js", import.meta.url)),
  ]);
}

export function defaultOrchestrationMcpCliPath(): string {
  return resolveFirstExisting([
    fileURLToPath(new URL("./orchestration-mcp-server.js", import.meta.url)),
    fileURLToPath(new URL("./orchestration/mcp-server.js", import.meta.url)),
    // When running from TypeScript source under Vitest, resolve the built dist CLI.
    fileURLToPath(new URL("../../dist/runtime/orchestration/mcp-server.js", import.meta.url)),
  ]);
}

export function defaultDevtoolsMcpCliPath(): string {
  return resolveFirstExisting([
    fileURLToPath(new URL("./devtools-mcp-server.js", import.meta.url)),
    fileURLToPath(new URL("../../dist/runtime/devtools-mcp-server.js", import.meta.url)),
  ]);
}

export function mcpEnvSecretRef(serverId: string, envName: string): string {
  return `mcp:${serverId}:env:${envName}`;
}

export function mcpHeaderSecretRef(serverId: string, headerName: string): string {
  return `mcp:${serverId}:header:${headerName}`;
}

export function mcpOauthClientSecretRef(serverId: string): string {
  return `mcp:${serverId}:oauth:client_secret`;
}

export function mcpOauthAccessTokenRef(serverId: string): string {
  return `mcp:${serverId}:oauth:access_token`;
}

export function mcpOauthRefreshTokenRef(serverId: string): string {
  return `mcp:${serverId}:oauth:refresh_token`;
}

export function mcpOauthExpiresAtRef(serverId: string): string {
  return `mcp:${serverId}:oauth:expires_at`;
}

/** Apply per-server allowedTools / deniedTools filters to discovered tools. */
export function filterDiscoveredTools(
  server: Pick<McpServerRecord, "allowedTools" | "deniedTools">,
  tools: McpDiscoveredTool[],
): McpDiscoveredTool[] {
  const allowed = server.allowedTools;
  const denied = new Set(server.deniedTools);
  return tools.filter((tool) => {
    if (allowed !== null && !allowed.includes(tool.name)) return false;
    if (denied.has(tool.name)) return false;
    return true;
  });
}

/** One policy layer (global or project) for a server. */
export interface McpPolicyLayer {
  enabled: boolean;
  allowedTools: string[] | null;
  deniedTools: readonly string[];
}

/** Per-thread override layer: `null` means inherit from the lower layer. */
export interface McpPolicyOverride {
  enabled?: boolean | null;
  allowedTools?: string[] | null;
  deniedTools?: string[] | null;
}

export interface EffectiveMcpPolicy {
  enabled: boolean;
  allowedTools: string[] | null;
  deniedTools: string[];
}

/**
 * Pure precedence resolution for per-thread MCP overrides:
 * - `enabled`: thread boolean wins; `null`/undefined inherits
 *   `global.enabled && (project?.enabled ?? true)`.
 * - `allowedTools`: most-specific non-null layer wins (thread > project > global).
 * - `deniedTools`: union of every layer's denied list.
 */
export function resolveEffectiveMcpPolicy(
  global: McpPolicyLayer,
  project?: McpPolicyLayer | null,
  threadOverride?: McpPolicyOverride | null,
): EffectiveMcpPolicy {
  const baseEnabled = project ? global.enabled && project.enabled : global.enabled;
  const enabled =
    threadOverride && threadOverride.enabled !== undefined && threadOverride.enabled !== null
      ? threadOverride.enabled
      : baseEnabled;
  let allowedTools: string[] | null = global.allowedTools;
  if (project && project.allowedTools !== null) allowedTools = project.allowedTools;
  if (
    threadOverride &&
    threadOverride.allowedTools !== undefined &&
    threadOverride.allowedTools !== null
  ) {
    allowedTools = threadOverride.allowedTools;
  }
  const denied = new Set<string>();
  for (const tool of global.deniedTools) denied.add(tool);
  for (const tool of project?.deniedTools ?? []) denied.add(tool);
  for (const tool of threadOverride?.deniedTools ?? []) denied.add(tool);
  return {
    enabled,
    allowedTools: allowedTools === null ? null : [...allowedTools],
    deniedTools: [...denied],
  };
}

export interface BuiltinMcpSpec {
  builtinId: string;
  name: string;
  cliPath: string;
  defaultEnabled: boolean;
  extraArgs?: string[];
}

export interface McpGatewayOptions {
  home?: string;
  dbPath?: string;
  browserMcp?: { enabled?: boolean; cliPath?: string; extraArgs?: string[] };
  orchestrationMcp?: { enabled?: boolean; cliPath?: string };
  devtoolsMcp?: { enabled?: boolean; cliPath?: string };
  /**
   * Ephemeral loopback internal MCP bridge connection details. Values are
   * injected strictly into child process environments — NEVER written to
   * `session-*.json` or any file on disk.
   */
  internalBridge?: {
    getUrl: () => string | null;
    getToken: () => string;
  };
  testTimeoutMs?: number;
  /** Optional pre-resolution OAuth refresh hook (called safely before expiry). */
  oauthRefresh?: (server: McpServerRecord) => Promise<unknown>;
  /** Optional loopback desktop CDP endpoint resolver (used to wire @playwright/mcp to the side-panel browser). */
  getDesktopCdpUrl?: () => string | null;
}

interface JsonRpcResult {
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseToolsFromListResult(result: unknown): McpDiscoveredTool[] {
  if (!isObject(result) || !Array.isArray(result.tools)) return [];
  const out: McpDiscoveredTool[] = [];
  for (const item of result.tools) {
    if (!isObject(item) || typeof item.name !== "string" || !item.name.trim()) continue;
    const tool: McpDiscoveredTool = { name: item.name };
    if (typeof item.description === "string" && item.description.trim()) {
      tool.description = item.description.trim();
    }
    out.push(tool);
  }
  return out;
}

function parseHttpJsonRpcResponse(text: string): JsonRpcResult | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isObject(parsed)) return parsed as JsonRpcResult;
  } catch {
    /* try SSE framing below */
  }
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (isObject(parsed)) return parsed as JsonRpcResult;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Single central MCP gateway shared across all coding harnesses (Pi,
 * Antigravity agy, OpenCode). Merges built-in servers (`noodlecup-browser` and
 * `noodlecup-orchestration`) with user-registered global/project servers.
 *
 * Security invariants:
 * - Zero raw secret values in SQLite, generated JSON files, API responses, or logs.
 * - Secret env values live only in SecretStore under `mcp:<id>:env:<KEY>` and
 *   are injected strictly into child process environments at launch/test time.
 * - Missing built-in CLI binaries are omitted gracefully instead of breaking launch.
 */
export class McpGateway {
  readonly home: string;
  readonly dbPath: string | undefined;
  private readonly builtins: BuiltinMcpSpec[];
  private readonly testTimeoutMs: number;
  private readonly oauthRefresh?: (server: McpServerRecord) => Promise<unknown>;
  private readonly internalBridge?: { getUrl: () => string | null; getToken: () => string };
  private readonly getDesktopCdpUrl: () => string | null;

  constructor(
    private readonly repos: Repositories,
    private readonly secretStore: SecretStore,
    opts: McpGatewayOptions = {},
  ) {
    this.home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.dbPath = opts.dbPath ?? process.env.NOODLECUP_DB ?? join(this.home, "noodlecup.db");
    this.testTimeoutMs = opts.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
    if (opts.oauthRefresh) this.oauthRefresh = opts.oauthRefresh;
    if (opts.internalBridge) this.internalBridge = opts.internalBridge;
    this.getDesktopCdpUrl = opts.getDesktopCdpUrl ?? (() => resolveDesktopCdpUrl()?.url ?? null);

    const browserDefault =
      opts.browserMcp?.enabled ?? process.env.NOODLECUP_BROWSER_MCP !== "0";
    const orchDefault =
      opts.orchestrationMcp?.enabled ?? process.env.NOODLECUP_ORCHESTRATION_MCP !== "0";
    const devtoolsDefault =
      opts.devtoolsMcp?.enabled ?? process.env.NOODLECUP_DEVTOOLS_MCP !== "0";

    this.builtins = [
      {
        builtinId: BUILTIN_BROWSER_MCP_ID,
        name: BUILTIN_BROWSER_MCP_ID,
        cliPath:
          opts.browserMcp?.cliPath ??
          process.env.NOODLECUP_BROWSER_MCP_CLI ??
          defaultBrowserMcpCliPath(),
        defaultEnabled: browserDefault,
        ...(opts.browserMcp?.extraArgs ? { extraArgs: opts.browserMcp.extraArgs } : {}),
      },
      {
        builtinId: BUILTIN_ORCHESTRATION_MCP_ID,
        name: BUILTIN_ORCHESTRATION_MCP_ID,
        cliPath:
          opts.orchestrationMcp?.cliPath ??
          process.env.NOODLECUP_ORCHESTRATION_MCP_CLI ??
          defaultOrchestrationMcpCliPath(),
        defaultEnabled: orchDefault,
      },
      {
        builtinId: BUILTIN_DEVTOOLS_MCP_ID,
        name: BUILTIN_DEVTOOLS_MCP_ID,
        cliPath:
          opts.devtoolsMcp?.cliPath ??
          process.env.NOODLECUP_DEVTOOLS_MCP_CLI ??
          defaultDevtoolsMcpCliPath(),
        defaultEnabled: devtoolsDefault,
      },
    ];
  }

  /** Synthesized or persisted record for one built-in server. */
  private builtinRecord(spec: BuiltinMcpSpec): McpServerRecord {
    const existing = this.repos.mcpServers.getByBuiltinId(spec.builtinId);
    if (existing) {
      return {
        ...existing,
        command: process.execPath,
        args: [spec.cliPath, ...(spec.extraArgs ?? [])],
        // Explicit constructor/env disablement takes precedence if DB row wasn't created;
        // once persisted via toggle, DB row controls enabled state.
      };
    }
    return {
      id: `builtin:${spec.builtinId}`,
      actorId: "system",
      name: spec.name,
      transport: "stdio",
      command: process.execPath,
      args: [spec.cliPath, ...(spec.extraArgs ?? [])],
      url: null,
      envNames: [],
      headerNames: [],
      oauthClientId: null,
      oauthScopes: [],
      oauthAuthUrl: null,
      oauthTokenUrl: null,
      oauthConnected: false,
      oauthIssuer: null,
      oauthRegistrationUrl: null,
      oauthRevocationUrl: null,
      oauthResourceUrl: null,
      oauthLastError: null,
      oauthLastTestedAt: null,
      lastToolCount: null,
      allowedTools: null,
      deniedTools: [],
      enabled: spec.defaultEnabled,
      scope: "global",
      projectId: null,
      builtinId: spec.builtinId,
      createdAt: 0,
      updatedAt: 0,
    };
  }

  private findBuiltinSpec(idOrBuiltinId: string): BuiltinMcpSpec | null {
    for (const spec of this.builtins) {
      if (idOrBuiltinId === spec.builtinId || idOrBuiltinId === `builtin:${spec.builtinId}`) {
        return spec;
      }
    }
    const row = this.repos.mcpServers.get(idOrBuiltinId);
    if (row?.builtinId) {
      return this.builtins.find((s) => s.builtinId === row.builtinId) ?? null;
    }
    return null;
  }

  listServers(projectId?: string | null): McpServerRecord[] {
    const builtinRows = this.builtins.map((spec) => this.builtinRecord(spec));
    const customRows = this.repos.mcpServers
      .list(projectId)
      .filter((row) => row.builtinId === null);
    return [...builtinRows, ...customRows];
  }

  getServer(id: string): McpServerRecord | null {
    const spec = this.findBuiltinSpec(id);
    if (spec) return this.builtinRecord(spec);
    return this.repos.mcpServers.get(id);
  }

  isBuiltin(id: string): boolean {
    return this.findBuiltinSpec(id) !== null;
  }

  /** Persist a built-in server's enabled toggle in SQLite. */
  setBuiltinEnabled(idOrBuiltinId: string, enabled: boolean): McpServerRecord | null {
    const spec = this.findBuiltinSpec(idOrBuiltinId);
    if (!spec) return null;
    return this.repos.mcpServers.upsertBuiltin({
      builtinId: spec.builtinId,
      name: spec.name,
      command: process.execPath,
      args: [spec.cliPath, ...(spec.extraArgs ?? [])],
      enabled,
    });
  }

  /** Save write-only secret env values into SecretStore (empty string deletes). */
  async saveEnvSecrets(serverId: string, envValues?: Record<string, string>): Promise<string[]> {
    if (!envValues) return [];
    const saved: string[] = [];
    for (const [rawKey, value] of Object.entries(envValues)) {
      const key = rawKey.trim();
      if (!key) continue;
      const ref = mcpEnvSecretRef(serverId, key);
      if (value.length === 0) {
        await this.secretStore.delete(ref);
      } else {
        await this.secretStore.set(ref, value);
        saved.push(key);
      }
    }
    return saved;
  }

  async deleteEnvSecrets(serverId: string, envNames: readonly string[]): Promise<void> {
    for (const key of envNames) {
      await this.secretStore.delete(mcpEnvSecretRef(serverId, key)).catch(() => {});
    }
  }

  /** Save write-only header values into SecretStore (empty string deletes). */
  async saveHeaderSecrets(serverId: string, headerValues?: Record<string, string>): Promise<string[]> {
    if (!headerValues) return [];
    const saved: string[] = [];
    for (const [rawKey, value] of Object.entries(headerValues)) {
      const key = rawKey.trim();
      if (!key) continue;
      const ref = mcpHeaderSecretRef(serverId, key);
      if (value.length === 0) {
        await this.secretStore.delete(ref);
      } else {
        await this.secretStore.set(ref, value);
        saved.push(key);
      }
    }
    return saved;
  }

  async deleteHeaderSecrets(serverId: string, headerNames: readonly string[]): Promise<void> {
    for (const key of headerNames) {
      await this.secretStore.delete(mcpHeaderSecretRef(serverId, key)).catch(() => {});
    }
  }

  /** Save write-only OAuth client secret into SecretStore (empty string deletes). */
  async saveOauthClientSecret(serverId: string, value?: string): Promise<void> {
    if (value === undefined) return;
    const ref = mcpOauthClientSecretRef(serverId);
    if (value.length === 0) await this.secretStore.delete(ref);
    else await this.secretStore.set(ref, value);
  }

  /** Clear all OAuth secrets for one server (client secret, tokens, expiry). */
  async deleteOauthSecrets(serverId: string): Promise<void> {
    await this.secretStore.delete(mcpOauthClientSecretRef(serverId)).catch(() => {});
    await this.secretStore.delete(mcpOauthAccessTokenRef(serverId)).catch(() => {});
    await this.secretStore.delete(mcpOauthRefreshTokenRef(serverId)).catch(() => {});
    await this.secretStore.delete(mcpOauthExpiresAtRef(serverId)).catch(() => {});
  }

  /** Resolve header values + OAuth bearer token for one server (launch/test only). */
  async resolveHeaderSecrets(server: McpServerRecord): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    let hasAuthorization = false;
    for (const name of server.headerNames) {
      const value = await this.secretStore.get(mcpHeaderSecretRef(server.id, name));
      if (value !== null && value.length > 0) {
        out[name] = value;
        if (name.toLowerCase() === "authorization") hasAuthorization = true;
      }
    }
    if (!hasAuthorization && server.oauthConnected) {
      if (this.oauthRefresh) {
        try {
          await this.oauthRefresh(server);
        } catch {
          /* refresh is best-effort; keep any existing token */
        }
      }
      const token = await this.secretStore.get(mcpOauthAccessTokenRef(server.id));
      if (token !== null && token.length > 0) out.Authorization = `Bearer ${token}`;
    }
    return out;
  }

  /** Resolve raw secret env values from SecretStore for one server (launch/test only). */
  async resolveServerSecrets(server: McpServerRecord): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const key of server.envNames) {
      const value = await this.secretStore.get(mcpEnvSecretRef(server.id, key));
      if (value !== null && value.length > 0) out[key] = value;
    }
    return out;
  }

  private overrideForThread(
    threadId: string,
    server: McpServerRecord,
  ): ReturnType<Repositories["threadMcpOverrides"]["get"]> {
    const direct = this.repos.threadMcpOverrides.get(threadId, server.id);
    if (direct) return direct;
    if (server.builtinId) {
      const byBuiltin = this.repos.threadMcpOverrides.get(threadId, server.builtinId);
      if (byBuiltin) return byBuiltin;
      return this.repos.threadMcpOverrides.get(threadId, `builtin:${server.builtinId}`);
    }
    return null;
  }

  private serversForThread(thread: ThreadRecord): McpServerRecord[] {
    const all = this.listServers(thread.projectId);
    const effective: McpServerRecord[] = [];
    for (const server of all) {
      if (server.scope === "project" && server.projectId !== thread.projectId) continue;
      const override = this.overrideForThread(thread.id, server);
      const policy = resolveEffectiveMcpPolicy(
        server.scope === "project"
          ? { enabled: true, allowedTools: null, deniedTools: [] }
          : { enabled: server.enabled, allowedTools: server.allowedTools, deniedTools: server.deniedTools },
        server.scope === "project"
          ? { enabled: server.enabled, allowedTools: server.allowedTools, deniedTools: server.deniedTools }
          : null,
        override,
      );
      if (!policy.enabled) continue;
      effective.push({
        ...server,
        enabled: true,
        allowedTools: policy.allowedTools,
        deniedTools: policy.deniedTools,
      });
    }
    return effective;
  }

  /** Ephemeral internal bridge env vars — strictly in memory for child process env injection. */
  private resolveInternalBridgeEnv(): Record<string, string> {
    if (!this.internalBridge) return {};
    const url = this.internalBridge.getUrl()?.trim();
    const token = this.internalBridge.getToken()?.trim();
    if (!url || !token) return {};
    return {
      NOODLECUP_SERVER_URL: url,
      NOODLECUP_INTERNAL_MCP_TOKEN: token,
    };
  }

  /** Compute deterministic env placeholder keys for HTTP headers, avoiding collisions across servers. */
  private computeHttpHeaderEnvKeys(servers: readonly McpServerRecord[]): Map<string, Map<string, string>> {
    const counts = new Map<string, number>();
    const serverHeaders = new Map<string, string[]>();
    for (const server of servers) {
      if (server.builtinId !== null || server.transport !== "http" || !server.url) continue;
      const names = [...server.headerNames];
      if (
        server.oauthConnected &&
        !names.some((name) => name.toLowerCase() === "authorization")
      ) {
        names.push("Authorization");
      }
      serverHeaders.set(server.id, names);
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const result = new Map<string, Map<string, string>>();
    for (const [serverId, names] of serverHeaders) {
      const mapping = new Map<string, string>();
      const safeId = sanitizeProfileKey(serverId).replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase();
      for (const name of names) {
        if ((counts.get(name) ?? 0) > 1) {
          const safeHeader = name.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase();
          mapping.set(name, `NOODLECUP_MCP_HDR_${safeId}_${safeHeader}`);
        } else {
          mapping.set(name, name);
        }
      }
      result.set(serverId, mapping);
    }
    return result;
  }

  /**
   * Resolve all secret env vars for enabled custom MCP servers matching a
   * thread, plus the ephemeral internal bridge env vars when any built-in
   * server is attached. Returned strictly for child process env injection —
   * never written to disk or logs.
   */
  async resolveEnvSecretsForThread(thread: ThreadRecord): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const servers = this.serversForThread(thread);
    const headerEnvKeys = this.computeHttpHeaderEnvKeys(servers);
    let hasBuiltin = false;
    for (const server of servers) {
      if (server.builtinId !== null) {
        hasBuiltin = true;
        continue;
      }
      if (server.envNames.length > 0) {
        const resolved = await this.resolveServerSecrets(server);
        Object.assign(out, resolved);
      }
      if (server.transport === "http" && (server.headerNames.length > 0 || server.oauthConnected)) {
        const resolvedHeaders = await this.resolveHeaderSecrets(server);
        const mapping = headerEnvKeys.get(server.id);
        for (const [headerName, value] of Object.entries(resolvedHeaders)) {
          const envKey = mapping?.get(headerName) ?? headerName;
          out[envKey] = value;
        }
      }
    }
    if (hasBuiltin) {
      Object.assign(out, this.resolveInternalBridgeEnv());
    }
    return out;
  }

  /** Non-secret env vars so spawned built-in MCP servers know DB/home/project/thread context. */
  private builtinEnv(thread?: ThreadRecord): Record<string, string> {
    return {
      NOODLECUP_HOME: this.home,
      ...(this.dbPath ? { NOODLECUP_DB: this.dbPath } : {}),
      ...(thread?.projectId ? { NOODLECUP_PROJECT_ID: thread.projectId } : {}),
      ...(thread?.id ? { NOODLECUP_THREAD_ID: thread.id } : {}),
      // Inside Electron, `process.execPath` is the GUI binary; run as plain Node stdio.
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    };
  }

  /**
   * Builds the merged `{ mcpServers: { ... } }` config for one thread and
   * writes a `0600` JSON file under `<home>/mcp/session-<profile>.json`.
   * Returns `{ mcpConfigPath: null, serverNames: [] }` when nothing is attached.
   *
   * NEVER writes raw secret values or `NOODLECUP_INTERNAL_MCP_TOKEN` to disk —
   * custom env vars are emitted only as `${ENV_NAME}` placeholders and both
   * custom secrets and internal bridge credentials are injected via child env.
   */
  buildSessionConfig(thread: ThreadRecord): {
    mcpConfigPath: string | null;
    serverNames: string[];
    config: McpGatewayConfig;
    warnings: string[];
  } {
    const profile = sanitizeProfileKey(thread.projectId ?? thread.id);
    const overrides = this.repos.threadMcpOverrides.listByThread(thread.id);
    const hasOverrides = overrides.length > 0;
    const mcpServers: Record<string, McpGatewayServerEntry> = {};
    const warnings: string[] = [];
    const effectiveServers = this.serversForThread(thread);
    const headerEnvKeys = this.computeHttpHeaderEnvKeys(effectiveServers);
    const cdpEndpoint = this.getDesktopCdpUrl();

    for (const server of effectiveServers) {
      if (server.builtinId === BUILTIN_BROWSER_MCP_ID) {
        const spec = this.findBuiltinSpec(server.builtinId);
        if (!spec || !existsSync(spec.cliPath)) {
          warnings.push(`Skipped built-in "${server.name}": CLI binary not found.`);
          continue; // CLI not built: omit gracefully
        }
        const args = [spec.cliPath, "--profile", profile, ...(spec.extraArgs ?? [])];
        mcpServers[server.name] = {
          command: process.execPath,
          args,
          env: { ...this.builtinEnv(thread), NOODLECUP_BROWSER_SESSION: profile },
        };
        continue;
      }
      if (server.builtinId === BUILTIN_ORCHESTRATION_MCP_ID || server.builtinId === BUILTIN_DEVTOOLS_MCP_ID) {
        const spec = this.findBuiltinSpec(server.builtinId);
        if (!spec || !existsSync(spec.cliPath)) {
          warnings.push(`Skipped built-in "${server.name}": CLI binary not found.`);
          continue; // CLI not built: omit gracefully
        }
        mcpServers[server.name] = {
          command: process.execPath,
          args: [spec.cliPath],
          env: this.builtinEnv(thread),
        };
        continue;
      }
      if (server.transport === "stdio") {
        if (!server.command) {
          warnings.push(`Skipped MCP server "${server.name}": missing command.`);
          continue;
        }
        const args = isPlaywrightMcpCommand(server.command, server.args)
          ? resolvePlaywrightMcpArgs(server.args, cdpEndpoint)
          : server.args;
        const entry: McpGatewayServerEntry = {
          command: server.command,
          ...(args.length > 0 ? { args } : {}),
        };
        if (server.envNames.length > 0) {
          const envPlaceholders: Record<string, string> = {};
          for (const key of server.envNames) envPlaceholders[key] = `\${${key}}`;
          entry.env = envPlaceholders;
        }
        mcpServers[server.name] = entry;
      } else if (server.transport === "http" && server.url) {
        const headers: Record<string, string> = {};
        const mapping = headerEnvKeys.get(server.id);
        for (const name of server.headerNames) {
          headers[name] = `\${${mapping?.get(name) ?? name}}`;
        }
        const hasAuthHeader = server.headerNames.some((name) => name.toLowerCase() === "authorization");
        if (server.oauthConnected && !hasAuthHeader) {
          // Value injected in memory by resolveHeaderSecrets() already includes the "Bearer " prefix.
          headers.Authorization = `\${${mapping?.get("Authorization") ?? "Authorization"}}`;
        } else if (!server.oauthConnected && !hasAuthHeader && server.oauthAuthUrl) {
          warnings.push(`MCP server "${server.name}" is attached without completed OAuth authorization.`);
        }
        mcpServers[server.name] = {
          url: server.url,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        };
      }
    }

    const serverNames = Object.keys(mcpServers);
    const config: McpGatewayConfig = { mcpServers };
    if (serverNames.length === 0) {
      return { mcpConfigPath: null, serverNames, config, warnings };
    }

    try {
      const dir = join(this.home, "mcp");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = hasOverrides
        ? join(dir, `session-${profile}-${sanitizeProfileKey(thread.id)}.json`)
        : join(dir, `session-${profile}.json`);
      writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
      try { chmodSync(file, 0o600); } catch { /* noop */ }
      return { mcpConfigPath: file, serverNames, config, warnings };
    } catch {
      return { mcpConfigPath: null, serverNames: [], config: { mcpServers: {} }, warnings };
    }
  }

  /**
   * Probes an MCP server (stdio spawn or HTTP JSON-RPC POST), runs
   * `initialize` + `tools/list`, and returns the real discovered tool list.
   */
  async testServer(id: string): Promise<McpServerTestResult> {
    const start = Date.now();
    const server = this.getServer(id);
    if (!server) {
      return {
        ok: false,
        serverId: id,
        name: id,
        toolCount: null,
        tools: [],
        error: "MCP server not found",
        durationMs: Date.now() - start,
      };
    }

    if (server.transport === "stdio") {
      return this.testStdioServer(server, start);
    }
    return this.testHttpServer(server, start);
  }

  private async testStdioServer(server: McpServerRecord, start: number): Promise<McpServerTestResult> {
    const spec = server.builtinId ? this.findBuiltinSpec(server.builtinId) : null;
    const command = spec ? process.execPath : server.command;
    const rawArgs = spec
      ? server.builtinId === BUILTIN_BROWSER_MCP_ID
        ? [spec.cliPath, "--profile", "probe", ...(spec.extraArgs ?? [])]
        : [spec.cliPath]
      : server.args;
    const args =
      !spec && isPlaywrightMcpCommand(command, rawArgs)
        ? resolvePlaywrightMcpArgs(rawArgs, this.getDesktopCdpUrl())
        : rawArgs;

    if (!command) {
      return {
        ok: false,
        serverId: server.id,
        name: server.name,
        toolCount: null,
        tools: [],
        error: "Missing command for stdio MCP server",
        durationMs: Date.now() - start,
      };
    }
    if (spec && !existsSync(spec.cliPath)) {
      return {
        ok: false,
        serverId: server.id,
        name: server.name,
        toolCount: null,
        tools: [],
        error: `CLI binary not found: ${spec.cliPath}`,
        durationMs: Date.now() - start,
      };
    }

    const secretEnv = server.builtinId === null ? await this.resolveServerSecrets(server) : {};
    const headerEnv =
      server.builtinId === null && server.transport === "http"
        ? await this.resolveHeaderSecrets(server)
        : {};
    const extraEnv = server.builtinId
      ? {
          ...this.builtinEnv(),
          ...(server.builtinId === BUILTIN_BROWSER_MCP_ID ? { NOODLECUP_BROWSER_SESSION: "probe" } : {}),
          ...this.resolveInternalBridgeEnv(),
        }
      : {};

    return new Promise<McpServerTestResult>((resolveDone) => {
      let settled = false;
      let buffer = "";
      let stderr = "";
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      const child = spawn(command, args, {
        env: { ...process.env, ...extraEnv, ...headerEnv, ...secretEnv },
        stdio: ["pipe", "pipe", "pipe"],
      });

      const finish = (res: Omit<McpServerTestResult, "serverId" | "name" | "durationMs">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try { child.stdin?.end(); } catch { /* noop */ }
        try { child.kill("SIGTERM"); } catch { /* noop */ }
        killTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch { /* noop */ }
        }, 500);
        killTimer.unref?.();
        resolveDone({
          serverId: server.id,
          name: server.name,
          durationMs: Date.now() - start,
          ...res,
        });
      };

      const timeout = setTimeout(() => {
        finish({ ok: false, toolCount: null, tools: [], error: `Timed out after ${this.testTimeoutMs}ms` });
      }, this.testTimeoutMs);
      timeout.unref?.();

      const send = (msg: Record<string, unknown>) => {
        try { child.stdin?.write(`${JSON.stringify(msg)}\n`); } catch { /* closed */ }
      };

      child.stderr?.on("data", (d: Buffer) => {
        if (stderr.length < 2000) stderr += d.toString("utf8");
      });
      child.on("error", (err) => {
        finish({ ok: false, toolCount: null, tools: [], error: err.message });
      });
      child.on("close", (code) => {
        if (!settled) {
          finish({
            ok: false,
            toolCount: null,
            tools: [],
            error: stderr.trim() || `Process exited with code ${code ?? -1} before returning tools/list`,
          });
        }
      });

      child.stdout?.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          let msg: JsonRpcResult;
          try { msg = JSON.parse(line) as JsonRpcResult; } catch { continue; }
          if (msg.id === 1) {
            if (msg.error) {
              finish({ ok: false, toolCount: null, tools: [], error: msg.error.message ?? "initialize failed" });
              return;
            }
            send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
            send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
          } else if (msg.id === 2) {
            if (msg.error) {
              finish({ ok: false, toolCount: null, tools: [], error: msg.error.message ?? "tools/list failed" });
              return;
            }
            const tools = filterDiscoveredTools(server, parseToolsFromListResult(msg.result));
            finish({ ok: true, toolCount: tools.length, tools, error: null });
            return;
          }
        }
      });

      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "noodlecup-gateway-probe", version: "0.1.0" },
        },
      });
    });
  }

  private async testHttpServer(server: McpServerRecord, start: number): Promise<McpServerTestResult> {
    if (!server.url) {
      return {
        ok: false,
        serverId: server.id,
        name: server.name,
        toolCount: null,
        tools: [],
        error: "Missing URL for HTTP MCP server",
        durationMs: Date.now() - start,
      };
    }
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(await this.resolveHeaderSecrets(server)),
      };
      const initRes = await fetch(server.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "noodlecup-gateway-probe", version: "0.1.0" },
          },
        }),
        signal: AbortSignal.timeout(this.testTimeoutMs),
      });
      if (!initRes.ok) {
        return {
          ok: false,
          serverId: server.id,
          name: server.name,
          toolCount: null,
          tools: [],
          error: `HTTP ${initRes.status} on initialize`,
          durationMs: Date.now() - start,
        };
      }
      const sessionId = initRes.headers.get("mcp-session-id");
      const initBody = parseHttpJsonRpcResponse(await initRes.text());
      if (initBody?.error) {
        return {
          ok: false,
          serverId: server.id,
          name: server.name,
          toolCount: null,
          tools: [],
          error: initBody.error.message ?? "initialize failed",
          durationMs: Date.now() - start,
        };
      }

      const listHeaders = { ...headers, ...(sessionId ? { "mcp-session-id": sessionId } : {}) };
      const listRes = await fetch(server.url, {
        method: "POST",
        headers: listHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        signal: AbortSignal.timeout(this.testTimeoutMs),
      });
      if (!listRes.ok) {
        return {
          ok: false,
          serverId: server.id,
          name: server.name,
          toolCount: null,
          tools: [],
          error: `HTTP ${listRes.status} on tools/list`,
          durationMs: Date.now() - start,
        };
      }
      const listBody = parseHttpJsonRpcResponse(await listRes.text());
      if (!listBody) {
        return {
          ok: false,
          serverId: server.id,
          name: server.name,
          toolCount: null,
          tools: [],
          error: "Invalid JSON-RPC response from tools/list",
          durationMs: Date.now() - start,
        };
      }
      if (listBody.error) {
        return {
          ok: false,
          serverId: server.id,
          name: server.name,
          toolCount: null,
          tools: [],
          error: listBody.error.message ?? "tools/list failed",
          durationMs: Date.now() - start,
        };
      }
      const tools = filterDiscoveredTools(server, parseToolsFromListResult(listBody.result));
      return {
        ok: true,
        serverId: server.id,
        name: server.name,
        toolCount: tools.length,
        tools,
        error: null,
        durationMs: Date.now() - start,
      };
    } catch (e) {
      return {
        ok: false,
        serverId: server.id,
        name: server.name,
        toolCount: null,
        tools: [],
        error: e instanceof Error ? e.message : String(e),
        durationMs: Date.now() - start,
      };
    }
  }
}
