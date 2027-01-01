import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Repositories } from "@noodlecup/db";
import type { NormalizedEvent, ThreadEventRecord, ThreadRecord } from "@noodlecup/domain";
import type { SecretStore } from "../secrets/store.js";
import type { SessionManager } from "./session-manager.js";

export const HTTP_MCP_TOKEN_SECRET_REF = "mcp:http:bearer_token";
const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
const MIN_WAIT_TIMEOUT_MS = 100;
const MAX_WAIT_TIMEOUT_MS = 55_000;
const WAIT_POLL_INTERVAL_MS = 250;
const DEFAULT_WAIT_TARGET_STATUSES = [
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
] as const;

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
    description:
      "Read a thread record and its persisted events. Set compact:true to receive coalesced turns instead of raw streaming deltas.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        afterSeq: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
        compact: { type: "boolean" },
        includeThinking: { type: "boolean" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "wait_thread",
    description:
      "Wait until a thread reaches a target status or emits new events past afterSeq (bounded 100..55000ms).",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        afterSeq: { type: "integer", minimum: 0 },
        targetStatuses: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 100, maximum: 55000 },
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

export interface CoalesceThreadEventsOptions {
  includeThinking?: boolean;
  previewChars?: number;
}

export interface CompactThreadMeta {
  id: string;
  projectId: string | null;
  profileId: string;
  title: string;
  status: string;
  model: string | null;
  effort: string | null;
  lastError: string | null;
  updatedAt: number;
}

export interface CoalescedTurn {
  type:
    | "user"
    | "assistant"
    | "thinking"
    | "tool_call"
    | "tool_result"
    | "status"
    | "error"
    | "usage"
    | "permission_request"
    | "permission_response"
    | "compaction"
    | "handoff"
    | "html_artifact";
  seq: number;
  endSeq?: number;
  text?: string;
  toolCallId?: string;
  name?: string;
  inputPreview?: string;
  outputPreview?: string;
  error?: string;
  isError?: boolean;
  status?: string;
  detail?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  costUsd?: number | null;
  requestId?: string;
  decision?: string;
  title?: string;
  artifactId?: string;
}

export interface CoalescedThreadEventsResult {
  turns: CoalescedTurn[];
  lastSeq: number;
  eventCount: number;
}

function truncatePreview(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function summarizeInput(input: unknown, maxChars: number): string | undefined {
  if (input === undefined) return undefined;
  if (typeof input === "string") return truncatePreview(input, maxChars);
  try {
    return truncatePreview(JSON.stringify(input), maxChars);
  } catch {
    return truncatePreview(String(input), maxChars);
  }
}

export function compactThreadMeta(thread: ThreadRecord): CompactThreadMeta {
  return {
    id: thread.id,
    projectId: thread.projectId,
    profileId: thread.profileId,
    title: thread.title,
    status: thread.status,
    model: thread.model ?? null,
    effort: thread.effort ?? null,
    lastError: thread.lastError ?? null,
    updatedAt: thread.updatedAt,
  };
}

/**
 * Pure coalescer for persisted `thread_events`: merges consecutive
 * `assistant_delta` chunks into one `assistant` turn, omits raw `thinking`
 * unless requested, summarizes `tool_call`/`tool_result` previews, and keeps
 * `user_message`, `status`, `error`, and honest `usage` summaries.
 */
export function coalesceThreadEvents(
  events: readonly ThreadEventRecord[],
  opts: CoalesceThreadEventsOptions = {},
): CoalescedThreadEventsResult {
  const includeThinking = opts.includeThinking === true;
  const previewChars =
    typeof opts.previewChars === "number" && Number.isFinite(opts.previewChars)
      ? Math.max(40, Math.min(2000, Math.trunc(opts.previewChars)))
      : 240;

  const turns: CoalescedTurn[] = [];
  let lastSeq = 0;
  let pendingDelta: { text: string; startSeq: number; endSeq: number } | null = null;

  const flushDelta = () => {
    if (!pendingDelta) return;
    if (pendingDelta.text.length > 0) {
      turns.push({
        type: "assistant",
        seq: pendingDelta.startSeq,
        ...(pendingDelta.endSeq !== pendingDelta.startSeq ? { endSeq: pendingDelta.endSeq } : {}),
        text: pendingDelta.text,
      });
    }
    pendingDelta = null;
  };

  for (const record of events) {
    if (record.seq > lastSeq) lastSeq = record.seq;
    let e: NormalizedEvent;
    try {
      e = JSON.parse(record.payloadJson) as NormalizedEvent;
    } catch {
      continue;
    }
    switch (e.type) {
      case "assistant_delta": {
        if (!pendingDelta) {
          pendingDelta = { text: e.text, startSeq: record.seq, endSeq: record.seq };
        } else {
          pendingDelta.text += e.text;
          pendingDelta.endSeq = record.seq;
        }
        break;
      }
      case "assistant_message": {
        // Avoid duplicating streamed deltas when the bridge persists the final assistant_message.
        const startSeq = pendingDelta ? pendingDelta.startSeq : record.seq;
        pendingDelta = null;
        if (e.text.trim()) {
          turns.push({
            type: "assistant",
            seq: startSeq,
            ...(record.seq !== startSeq ? { endSeq: record.seq } : {}),
            text: e.text,
          });
        }
        break;
      }
      case "thinking": {
        if (!includeThinking) break;
        flushDelta();
        if (e.text.trim()) {
          turns.push({ type: "thinking", seq: record.seq, text: e.text });
        }
        break;
      }
      case "user_message": {
        flushDelta();
        turns.push({ type: "user", seq: record.seq, text: e.text });
        break;
      }
      case "tool_call": {
        flushDelta();
        const inputPreview = summarizeInput(e.input, previewChars);
        turns.push({
          type: "tool_call",
          seq: record.seq,
          toolCallId: e.toolCallId,
          name: e.name,
          ...(inputPreview !== undefined ? { inputPreview } : {}),
        });
        break;
      }
      case "tool_result": {
        flushDelta();
        const outputPreview =
          e.output !== undefined ? truncatePreview(e.output, previewChars) : undefined;
        turns.push({
          type: "tool_result",
          seq: record.seq,
          toolCallId: e.toolCallId,
          ...(e.name ? { name: e.name } : {}),
          ...(e.isError !== undefined ? { isError: e.isError } : {}),
          ...(outputPreview !== undefined ? { outputPreview } : {}),
          ...(e.error ? { error: truncatePreview(e.error, previewChars) } : {}),
        });
        break;
      }
      case "status": {
        flushDelta();
        turns.push({
          type: "status",
          seq: record.seq,
          status: e.status,
          ...(e.detail ? { detail: e.detail } : {}),
        });
        break;
      }
      case "error": {
        flushDelta();
        turns.push({
          type: "error",
          seq: record.seq,
          error: e.message,
        });
        break;
      }
      case "usage": {
        flushDelta();
        turns.push({
          type: "usage",
          seq: record.seq,
          ...(e.inputTokens !== undefined ? { inputTokens: e.inputTokens } : {}),
          ...(e.outputTokens !== undefined ? { outputTokens: e.outputTokens } : {}),
          ...(e.reasoningTokens !== undefined ? { reasoningTokens: e.reasoningTokens } : {}),
          ...(e.cacheReadTokens !== undefined ? { cacheReadTokens: e.cacheReadTokens } : {}),
          ...(e.cacheWriteTokens !== undefined ? { cacheWriteTokens: e.cacheWriteTokens } : {}),
          ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}),
        });
        break;
      }
      case "permission_request": {
        flushDelta();
        turns.push({
          type: "permission_request",
          seq: record.seq,
          requestId: e.requestId,
          ...(e.title ? { title: e.title } : {}),
        });
        break;
      }
      case "permission_response": {
        flushDelta();
        turns.push({
          type: "permission_response",
          seq: record.seq,
          requestId: e.requestId,
          decision: e.decision,
        });
        break;
      }
      case "compaction": {
        flushDelta();
        turns.push({
          type: "compaction",
          seq: record.seq,
          status: e.status,
          ...(e.error ? { error: e.error } : {}),
        });
        break;
      }
      case "handoff": {
        flushDelta();
        turns.push({
          type: "handoff",
          seq: record.seq,
          name: e.profileName,
        });
        break;
      }
      case "html_artifact": {
        flushDelta();
        turns.push({
          type: "html_artifact",
          seq: record.seq,
          artifactId: e.artifactId,
          title: e.title,
        });
        break;
      }
      default:
        break;
    }
  }
  flushDelta();

  return {
    turns,
    lastSeq,
    eventCount: events.length,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
      const compact = args.compact === true;
      const includeThinking = args.includeThinking === true;
      if (!compact) {
        const events = repos.threadEvents.listAfterSeq(threadId, afterSeq, limit);
        return { thread, events };
      }
      // Fetch one extra row to report honest hasMore without truncating silently.
      const fetched = repos.threadEvents.listAfterSeq(threadId, afterSeq, limit + 1);
      const hasMore = fetched.length > limit;
      const events = hasMore ? fetched.slice(0, limit) : fetched;
      const coalesced = coalesceThreadEvents(events, { includeThinking });
      return {
        thread: compactThreadMeta(thread),
        turns: coalesced.turns,
        lastSeq: coalesced.lastSeq > 0 ? coalesced.lastSeq : afterSeq,
        eventCount: coalesced.eventCount,
        hasMore,
      };
    }
    case "wait_thread": {
      const threadId = typeof args.threadId === "string" ? args.threadId.trim() : "";
      if (!threadId) throw new Error('argument "threadId" is required');
      const hasAfterSeq = typeof args.afterSeq === "number" && Number.isFinite(args.afterSeq);
      const afterSeq = hasAfterSeq ? Math.max(0, Math.trunc(args.afterSeq as number)) : 0;
      const timeoutMs =
        typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(MIN_WAIT_TIMEOUT_MS, Math.trunc(args.timeoutMs)))
          : DEFAULT_WAIT_TIMEOUT_MS;
      const targetStatuses = Array.isArray(args.targetStatuses)
        ? new Set(
            args.targetStatuses
              .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
              .map((s) => s.trim()),
          )
        : new Set<string>(DEFAULT_WAIT_TARGET_STATUSES);

      const deadline = Date.now() + timeoutMs;
      while (true) {
        const thread = repos.threads.get(threadId);
        if (!thread) throw new Error("thread not found");
        const events = repos.threadEvents.listAfterSeq(threadId, afterSeq, 500);
        const coalesced = coalesceThreadEvents(events);
        const lastSeq = coalesced.lastSeq > 0 ? coalesced.lastSeq : afterSeq;

        if (targetStatuses.has(thread.status)) {
          return {
            timedOut: false,
            reason: "status",
            thread: compactThreadMeta(thread),
            turns: coalesced.turns,
            lastSeq,
            eventCount: coalesced.eventCount,
          };
        }
        if (hasAfterSeq && events.length > 0) {
          return {
            timedOut: false,
            reason: "events",
            thread: compactThreadMeta(thread),
            turns: coalesced.turns,
            lastSeq,
            eventCount: coalesced.eventCount,
          };
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          return {
            timedOut: true,
            thread: compactThreadMeta(thread),
            turns: coalesced.turns,
            lastSeq,
            eventCount: coalesced.eventCount,
          };
        }
        await sleep(Math.min(WAIT_POLL_INTERVAL_MS, remaining));
      }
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
