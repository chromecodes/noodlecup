import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, createRepositories, type Repositories } from "@noodlecup/db";
import {
  hasInternalMcpBridgeEnv,
  serveStdioViaBridge,
  type PermissionMode,
  type ThreadNotifyParent,
  type ThreadVisibility,
} from "@noodlecup/domain";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";
import { HandoverEngine } from "./handover-engine.js";
import type { OrchestratorLoop } from "./orchestrator-loop.js";
import { SwitchEngine } from "./switch-engine.js";
import { WorktreeHandoff } from "./worktree-handoff.js";
import type { SubagentService } from "../subagent-service.js";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const SERVER_INFO = {
  name: "noodlecup-orchestration-mcp",
  version: "0.1.0",
};

/**
 * The 10 orchestration tool definitions (exported for live tool-profile summaries).
 * Module tools such as `brainstorm_*` live on the `noodlecup-devtools` MCP server.
 */
export const TOOL_DEFINITIONS = [
  {
    name: "lock_read",
    description: "Read one lock or list active file locks for a project/ticket.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        projectId: { type: "string" },
        ticketId: { type: "string" },
        path: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "lock_acquire",
    description: "Atomically acquire a single file lock for a ticket.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        ticketId: { type: "string" },
        path: { type: "string" },
        holderProfileId: { type: "string" },
        leaseMs: { type: "number" },
      },
      required: ["projectId", "ticketId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "lock_edit_temp",
    description: "Propose an edit to a locked file through the 3-way handover engine.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        ticketId: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
        actorId: { type: "string" },
      },
      required: ["projectId", "ticketId", "path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "lock_release",
    description: "Release a lock by id or release locks held by a ticket.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ticketId: { type: "string" },
        path: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "delegate_task",
    description:
      "Spawn a live thread-native subagent (default when live subagent service is connected), or create & start a ticket workflow when useTicket:true or parentTicketId/ticketId is supplied.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        title: { type: "string" },
        profileId: { type: "string" },
        model: { type: "string" },
        projectId: { type: "string" },
        parentThreadId: { type: "string" },
        workspaceMode: { type: "string", enum: ["shared", "worktree"] },
        branchName: { type: "string" },
        permissionMode: { type: "string", enum: ["prompt", "auto"] },
        visibility: { type: "string", enum: ["visible", "hidden"] },
        notifyParent: { type: "string", enum: ["auto", "off"] },
        parentTicketId: { type: "string" },
        ticketId: { type: "string" },
        useTicket: { type: "boolean" },
        type: { type: "string" },
        scope: { type: "string" },
        size: { type: "string" },
        effort: { type: "string" },
        wait: { type: "boolean" },
        timeoutMs: { type: "number" },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "spawn_subagent",
    description: "Spawn and immediately launch a fork-safe child thread inheriting live parent defaults.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        title: { type: "string" },
        parentThreadId: { type: "string" },
        projectId: { type: "string" },
        profileId: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        permissionMode: { type: "string", enum: ["prompt", "auto"] },
        workspaceMode: { type: "string", enum: ["shared", "worktree"] },
        branchName: { type: "string" },
        visibility: { type: "string", enum: ["visible", "hidden"] },
        notifyParent: { type: "string", enum: ["auto", "off"] },
        wait: { type: "boolean" },
        timeoutMs: { type: "number" },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "subagent_status",
    description: "Read live status, event count, child count, last assistant summary, and last error for a subagent thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "subagent_list",
    description: "List descendant subagent threads and event counts for a parent thread.",
    inputSchema: {
      type: "object",
      properties: {
        parentThreadId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "subagent_cancel",
    description: "Cancel a running subagent thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "worktree_handoff",
    description: "Promote a ticket from shared checkout to an isolated git worktree.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        branchName: { type: "string" },
      },
      required: ["ticketId"],
      additionalProperties: false,
    },
  },
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || v.trim().length === 0) {
    throw new Error(`argument "${key}" must be a non-empty string`);
  }
  return v;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new Error(`argument "${key}" must be a string`);
  return v;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new Error(`argument "${key}" must be a non-negative number`);
  }
  return v;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new Error(`argument "${key}" must be a boolean`);
  return v;
}

export interface McpServerContext {
  repos: Repositories;
  config?: Partial<OrchestrationConfig> | OrchestrationConfig;
  home?: string;
  worktreesRoot?: string;
  switches?: SwitchEngine;
  handovers?: HandoverEngine;
  worktree?: WorktreeHandoff;
  orchestrator?: OrchestratorLoop;
  subagentService?: SubagentService;
  /** Validated caller thread ID (from internal loopback bridge). */
  threadId?: string;
  /** Validated caller project ID (from internal loopback bridge). */
  projectId?: string;
}

/**
 * JSON-RPC stdio MCP handler exposing orchestration lock/handover/delegation
 * and live thread-native subagent tools without any heavyweight MCP dependency.
 */
export class McpHandler {
  private readonly config: OrchestrationConfig;
  private readonly switches: SwitchEngine;
  private readonly handovers: HandoverEngine;
  private readonly worktree: WorktreeHandoff;

  constructor(private readonly ctx: McpServerContext) {
    const home = ctx.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.config = resolveOrchestrationConfig(ctx.config ?? {});
    this.switches = ctx.switches ?? new SwitchEngine(ctx.repos, this.config);
    this.handovers = ctx.handovers ?? new HandoverEngine(ctx.repos, this.config, this.switches);
    this.worktree =
      ctx.worktree ??
      new WorktreeHandoff(ctx.repos, {
        config: this.config,
        home,
        ...(ctx.worktreesRoot ? { worktreesRoot: ctx.worktreesRoot } : {}),
      });
  }

  private async runSpawnSubagent(args: Record<string, unknown>) {
    if (!this.ctx.subagentService) {
      throw new Error(
        "Live subagent execution requires the running Noodlecup server bridge (NOODLECUP_SERVER_URL / NOODLECUP_INTERNAL_MCP_TOKEN)",
      );
    }
    const task = requiredString(args, "task");
    const title = optionalString(args, "title");
    const explicitParentId = optionalString(args, "parentThreadId");
    const projectIdArg =
      args.projectId === null ? null : optionalString(args, "projectId");
    const profileId = optionalString(args, "profileId");
    const model = optionalString(args, "model");
    const effort = optionalString(args, "effort");
    const workspaceModeRaw = optionalString(args, "workspaceMode");
    if (
      workspaceModeRaw !== undefined &&
      workspaceModeRaw !== "shared" &&
      workspaceModeRaw !== "worktree"
    ) {
      throw new Error('workspaceMode must be "shared" or "worktree"');
    }
    const permissionModeRaw = optionalString(args, "permissionMode");
    if (
      permissionModeRaw !== undefined &&
      permissionModeRaw !== "prompt" &&
      permissionModeRaw !== "auto"
    ) {
      throw new Error('permissionMode must be "prompt" or "auto"');
    }
    const visibilityRaw = optionalString(args, "visibility");
    if (
      visibilityRaw !== undefined &&
      visibilityRaw !== "visible" &&
      visibilityRaw !== "hidden"
    ) {
      throw new Error('visibility must be "visible" or "hidden"');
    }
    const notifyParentRaw = optionalString(args, "notifyParent");
    if (
      notifyParentRaw !== undefined &&
      notifyParentRaw !== "auto" &&
      notifyParentRaw !== "off"
    ) {
      throw new Error('notifyParent must be "auto" or "off"');
    }
    const branchName = optionalString(args, "branchName");
    const wait = optionalBoolean(args, "wait");
    const timeoutMs = optionalNumber(args, "timeoutMs");

    return this.ctx.subagentService.spawnSubagent({
      task,
      ...(title ? { title } : {}),
      ...(explicitParentId !== undefined ? { parentThreadId: explicitParentId } : {}),
      ...(this.ctx.threadId ? { callerThreadId: this.ctx.threadId } : {}),
      ...(projectIdArg !== undefined ? { projectId: projectIdArg } : {}),
      ...(profileId ? { profileId } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(permissionModeRaw ? { permissionMode: permissionModeRaw as PermissionMode } : {}),
      ...(workspaceModeRaw ? { workspaceMode: workspaceModeRaw } : {}),
      ...(branchName ? { branchName } : {}),
      ...(visibilityRaw ? { visibility: visibilityRaw as ThreadVisibility } : {}),
      ...(notifyParentRaw ? { notifyParent: notifyParentRaw as ThreadNotifyParent } : {}),
      ...(wait !== undefined ? { wait } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { repos } = this.ctx;
    switch (name) {
      case "lock_read": {
        const id = optionalString(args, "id");
        const projectId = optionalString(args, "projectId");
        const ticketId = optionalString(args, "ticketId");
        const path = optionalString(args, "path");
        if (id) {
          const lock = repos.fileLocks.get(id);
          return { lock, locks: lock ? [lock] : [] };
        }
        if (projectId && path) {
          const rel = path.trim().replace(/\\/g, "/");
          const lock = repos.fileLocks.getByPath(projectId, rel);
          const locked = lock !== null && lock.leaseExpiresAt > Date.now();
          return { locked, lock, locks: lock ? [lock] : [] };
        }
        if (ticketId && !projectId) {
          return { locks: repos.fileLocks.listByTicket(ticketId) };
        }
        if (projectId) {
          return { locks: repos.fileLocks.listByProject(projectId) };
        }
        return { locks: repos.fileLocks.listAll() };
      }
      case "lock_acquire": {
        const projectId = requiredString(args, "projectId");
        const ticketId = requiredString(args, "ticketId");
        const path = requiredString(args, "path");
        const holderProfileId = optionalString(args, "holderProfileId") ?? "local-user";
        const leaseMs = optionalNumber(args, "leaseMs");
        const project = repos.projects.get(projectId);
        if (!project) throw new Error("project not found");
        const res = await this.switches.acquire({
          projectId,
          ticketId,
          relPath: path,
          holderProfileId,
          rootPath: project.rootPath,
          ...(leaseMs !== undefined ? { leaseMs } : {}),
        });
        if (!res.ok) {
          throw new Error(res.error);
        }
        return { ok: true, lock: res.lock };
      }
      case "lock_edit_temp": {
        const projectId = requiredString(args, "projectId");
        const ticketId = requiredString(args, "ticketId");
        const path = requiredString(args, "path");
        const content = requiredString(args, "content");
        const actorId = optionalString(args, "actorId");
        const project = repos.projects.get(projectId);
        if (!project) throw new Error("project not found");
        const lock = repos.fileLocks.getByPath(projectId, path.trim().replace(/\\/g, "/"));
        if (!lock) throw new Error(`path is not locked: ${path}`);
        const handover = await this.handovers.handleContendedEdit({
          projectId,
          ticketId,
          rootPath: project.rootPath,
          relPath: lock.relPath,
          tempContent: content,
          baseBlobHash: lock.baseBlobHash,
          ...(actorId ? { actorId } : {}),
        });
        return { ok: true, handover };
      }
      case "lock_release": {
        const id = optionalString(args, "id");
        const ticketId = optionalString(args, "ticketId");
        const path = optionalString(args, "path");
        if (id) {
          const released = this.switches.release(id);
          return { ok: true, released };
        }
        if (ticketId && path) {
          const normalized = path.trim().replace(/\\/g, "/");
          const locks = repos.fileLocks.listByTicket(ticketId);
          const lock = locks.find((l) => l.relPath === normalized);
          if (!lock) return { ok: true, released: null };
          return { ok: true, released: this.switches.release(lock.id) };
        }
        if (ticketId) {
          return { ok: true, released: this.switches.releaseByTicket(ticketId) };
        }
        throw new Error('lock_release requires "id" or "ticketId"');
      }
      case "spawn_subagent": {
        return this.runSpawnSubagent(args);
      }
      case "subagent_status": {
        if (!this.ctx.subagentService) {
          throw new Error("Live subagent service is not available");
        }
        const threadId = requiredString(args, "threadId");
        return { ok: true, ...this.ctx.subagentService.getStatus(threadId) };
      }
      case "subagent_list": {
        if (!this.ctx.subagentService) {
          throw new Error("Live subagent service is not available");
        }
        const parentThreadId = optionalString(args, "parentThreadId") ?? this.ctx.threadId;
        if (!parentThreadId) {
          throw new Error('subagent_list requires "parentThreadId" (or active caller thread)');
        }
        return { ok: true, ...this.ctx.subagentService.list(parentThreadId) };
      }
      case "subagent_cancel": {
        if (!this.ctx.subagentService) {
          throw new Error("Live subagent service is not available");
        }
        const threadId = requiredString(args, "threadId");
        return this.ctx.subagentService.cancel(threadId);
      }
      case "delegate_task": {
        const useTicket = optionalBoolean(args, "useTicket") === true;
        const parentTicketId = optionalString(args, "parentTicketId");
        const explicitTicketId = optionalString(args, "ticketId");
        const ticketMode = useTicket || Boolean(parentTicketId) || Boolean(explicitTicketId);

        if (!ticketMode && this.ctx.subagentService) {
          return this.runSpawnSubagent(args);
        }

        const task = requiredString(args, "task");
        const parent = parentTicketId ? repos.tickets.get(parentTicketId) : null;
        if (parentTicketId && !parent) {
          throw new Error("parent ticket not found");
        }
        const projectId =
          optionalString(args, "projectId") ?? parent?.projectId ?? this.ctx.projectId;
        if (!projectId) {
          throw new Error("delegate_task requires an explicit projectId (or parentTicketId)");
        }
        const project = repos.projects.get(projectId);
        if (!project) throw new Error("project not found");
        const workspaceModeRaw = optionalString(args, "workspaceMode") ?? "shared";
        if (workspaceModeRaw !== "shared" && workspaceModeRaw !== "worktree") {
          throw new Error('workspaceMode must be "shared" or "worktree"');
        }
        const profileId = optionalString(args, "profileId");
        const model = optionalString(args, "model");
        const effort = optionalString(args, "effort");
        const parentThreadId = optionalString(args, "parentThreadId") ?? this.ctx.threadId ?? null;
        let thread: ReturnType<Repositories["threads"]["get"]> = null;
        if (profileId) {
          if (!repos.profiles.get(profileId)) throw new Error("profile not found");
          thread = repos.threads.create({
            projectId,
            profileId,
            parentThreadId,
            title: task.slice(0, 80),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
            workspaceMode: workspaceModeRaw,
            originKind: parentThreadId ? "spawn" : "manual",
            notifyParent: "off",
          });
        }
        const ticket = repos.tickets.create({
          projectId,
          task,
          type: optionalString(args, "type") ?? "delegated",
          workspaceMode: workspaceModeRaw,
          ...(parentTicketId ? { parentTicketId } : {}),
          ...(thread ? { threadId: thread.id } : {}),
          ...(optionalString(args, "scope") ? { scope: optionalString(args, "scope") } : {}),
          ...(optionalString(args, "size") ? { size: optionalString(args, "size") } : {}),
          ...(effort ? { effort } : {}),
        });
        repos.ticketSteps.append({
          ticketId: ticket.id,
          actorId: "local-user",
          role: "orchestrator",
          kind: "delegated",
          summary: `Delegated task: ${task.slice(0, 120)}`,
          payload: {
            parentTicketId: parentTicketId ?? null,
            profileId: profileId ?? null,
            workspaceMode: workspaceModeRaw,
            ...(model ? { model } : {}),
          },
        });
        let startedTicket = ticket;
        if (this.ctx.orchestrator) {
          startedTicket = this.ctx.orchestrator.start(ticket.id) ?? ticket;
        }
        return { ok: true, ticket: startedTicket, thread, prompt: task };
      }
      case "worktree_handoff": {
        const ticketId = requiredString(args, "ticketId");
        const branchName = optionalString(args, "branchName");
        const res = await this.worktree.promote(
          ticketId,
          branchName ? { branchName } : {},
        );
        if (!res.ok) throw new Error(res.error);
        return res;
      }
      default:
        throw new Error(`unknown tool: ${name}`);
    }
  }

  async handleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    const id =
      isObject(msg) && (typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null)
        ? (msg.id as string | number | null)
        : null;
    if (!isObject(msg) || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "invalid request" },
      };
    }
    const method = msg.method;
    const params = isObject(msg.params) ? msg.params : {};
    const isNotification = msg.id === undefined;

    if (method.startsWith("notifications/")) return null;

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return isNotification
        ? null
        : { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      if (!name || !TOOL_DEFINITIONS.some((t) => t.name === name)) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `unknown tool: ${name || "(missing)"}` },
        };
      }
      const args = isObject(params.arguments) ? params.arguments : {};
      try {
        const result = await this.callTool(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result) }],
            isError: false,
          },
        };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            isError: true,
          },
        };
      }
    }
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `method not found: ${method}` },
    };
  }
}

/** Connect a line-delimited JSON-RPC stream (MCP stdio transport). */
export function serveMcpStdio(opts: {
  repos: Repositories;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  config?: Partial<OrchestrationConfig> | OrchestrationConfig;
  home?: string;
}): Promise<void> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const handler = new McpHandler({
    repos: opts.repos,
    ...(opts.config ? { config: opts.config } : {}),
    ...(opts.home ? { home: opts.home } : {}),
  });
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();

  const write = (value: unknown) => {
    try {
      output.write(`${JSON.stringify(value)}\n`);
    } catch {
      /* client went away */
    }
  };

  return new Promise<void>((resolveDone) => {
    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          write({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "parse error" },
          });
          return;
        }
        const res = await handler.handleMessage(parsed);
        if (res) write(res);
      });
    };
    input.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    input.on("error", () => {
      void chain.finally(resolveDone);
    });
    input.on("end", () => {
      if (buffer.trim()) handleLine(buffer);
      buffer = "";
      void chain.finally(resolveDone);
    });
  });
}

async function main(): Promise<void> {
  if (hasInternalMcpBridgeEnv(process.env)) {
    await serveStdioViaBridge({ server: "orchestration", env: process.env });
    return;
  }
  const home = process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const dbPath = process.env.NOODLECUP_DB ?? join(home, "noodlecup.db");
  const db = openDb(dbPath);
  const repos = createRepositories(db);
  try {
    await serveMcpStdio({ repos, home });
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry && entry === fileURLToPath(import.meta.url)) {
  void main().catch((e) => {
    try {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    } catch {
      /* noop */
    }
    process.exitCode = 1;
  });
}
