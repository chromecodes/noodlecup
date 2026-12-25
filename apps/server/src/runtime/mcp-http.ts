import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Repositories } from "@noodlecup/db";
import type { SecretStore } from "../secrets/store.js";
import type { SessionManager } from "./session-manager.js";

export const HTTP_MCP_TOKEN_SECRET_REF = "mcp:http:bearer_token";

export const HTTP_MCP_TOOLS = [
  {
    name: "list_threads",
    description: "List threads in Noodlecup, optionally filtered by projectId.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "launch_thread",
    description: "Create a new thread and optionally dispatch an initial user message.",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string" },
        projectId: { type: "string" },
        title: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        prompt: { type: "string" },
      },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "read_thread",
    description: "Read a thread record and its persisted events.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        afterSeq: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "send_message",
    description: "Send a user message to an existing thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        text: { type: "string" },
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
  },
] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Constant-time bearer token check (returns false on missing/mismatched length). */
export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1]!.trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/** Ensures a CSPRNG bearer token exists in SecretStore for loopback `POST /mcp`. */
export async function ensureHttpMcpToken(secretStore: SecretStore): Promise<string> {
  const existing = await secretStore.get(HTTP_MCP_TOKEN_SECRET_REF);
  if (existing && existing.length >= 16) return existing;
  const token = randomBytes(32).toString("base64url");
  await secretStore.set(HTTP_MCP_TOKEN_SECRET_REF, token);
  return token;
}

export interface HttpMcpResponse {
  status: number;
  body: Record<string, unknown> | null;
}

/**
 * Handles one JSON-RPC request for the opt-in loopback `POST /mcp` endpoint
 * (Phase T1 blueprint — T3 Code parity).
 */
export async function handleHttpMcpRequest(
  ctx: { repos: Repositories; sessionManager: SessionManager },
  msg: unknown,
): Promise<HttpMcpResponse> {
  const id =
    isObject(msg) && (typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null)
      ? (msg.id as string | number | null)
      : null;
  if (!isObject(msg) || typeof msg.method !== "string") {
    return {
      status: 400,
      body: { jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request" } },
    };
  }
  const method = msg.method;
  const params = isObject(msg.params) ? msg.params : {};
  const isNotification = msg.id === undefined;

  if (method.startsWith("notifications/")) return { status: 202, body: null };

  if (method === "initialize") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "noodlecup-http-mcp", version: "0.1.0" },
        },
      },
    };
  }
  if (method === "ping") {
    return isNotification ? { status: 202, body: null } : { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
  }
  if (method === "tools/list") {
    return isNotification
      ? { status: 202, body: null }
      : { status: 200, body: { jsonrpc: "2.0", id, result: { tools: HTTP_MCP_TOOLS } } };
  }
  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const args = isObject(params.arguments) ? params.arguments : {};
    if (!HTTP_MCP_TOOLS.some((t) => t.name === name)) {
      return {
        status: 200,
        body: { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${name || "(missing)"}` } },
      };
    }
    try {
      const result = await invokeTool(ctx, name, args);
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false },
        },
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true },
        },
      };
    }
  }
  if (isNotification) return { status: 202, body: null };
  return {
    status: 200,
    body: { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } },
  };
}

async function invokeTool(
  ctx: { repos: Repositories; sessionManager: SessionManager },
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { repos, sessionManager } = ctx;
  switch (name) {
    case "list_threads": {
      const projectId = typeof args.projectId === "string" && args.projectId.length > 0 ? args.projectId : undefined;
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(500, Math.max(1, Math.trunc(args.limit))) : 100;
      const threads = repos.threads.list(projectId).slice(0, limit);
      return { threads };
    }
    case "launch_thread": {
      const profileId = typeof args.profileId === "string" ? args.profileId.trim() : "";
      if (!profileId) throw new Error('argument "profileId" is required');
      if (!repos.profiles.get(profileId)) throw new Error("profile not found");
      const projectId = typeof args.projectId === "string" && args.projectId.length > 0 ? args.projectId : null;
      if (projectId && !repos.projects.get(projectId)) throw new Error("project not found");
      const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
      const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
      const effort = typeof args.effort === "string" && args.effort.trim() ? args.effort.trim() : undefined;
      const thread = repos.threads.create({
        projectId,
        profileId,
        ...(title ? { title } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (prompt) {
        await sessionManager.sendMessage(thread.id, prompt);
      }
      return { thread: repos.threads.get(thread.id) ?? thread, dispatched: prompt.length > 0 };
    }
    case "read_thread": {
      const threadId = typeof args.threadId === "string" ? args.threadId.trim() : "";
      if (!threadId) throw new Error('argument "threadId" is required');
      const thread = repos.threads.get(threadId);
      if (!thread) throw new Error("thread not found");
      const afterSeq = typeof args.afterSeq === "number" && Number.isFinite(args.afterSeq) ? Math.max(0, Math.trunc(args.afterSeq)) : 0;
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(1000, Math.max(1, Math.trunc(args.limit))) : 200;
      const events = repos.threadEvents.listAfterSeq(threadId, afterSeq, limit);
      return { thread, events };
    }
    case "send_message": {
      const threadId = typeof args.threadId === "string" ? args.threadId.trim() : "";
      const text = typeof args.text === "string" ? args.text : "";
      if (!threadId) throw new Error('argument "threadId" is required');
      if (!text.trim()) throw new Error('argument "text" is required');
      if (!repos.threads.get(threadId)) throw new Error("thread not found");
      await sessionManager.sendMessage(threadId, text);
      return { ok: true, threadId };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
