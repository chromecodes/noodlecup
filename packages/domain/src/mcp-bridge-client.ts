/**
 * Shared pure client helper for built-in stdio MCP shims (`browser`, `devtools`,
 * `orchestration`) forwarding JSON-RPC messages to the server's loopback-only
 * `POST /internal/mcp/:server` bridge.
 *
 * Lives in `@noodlecup/domain` so `@noodlecup/browser` and `@noodlecup/server`
 * share one implementation with zero circular dependencies.
 *
 * Security invariants:
 * - Never includes `NOODLECUP_INTERNAL_MCP_TOKEN` in returned payloads, error
 *   messages, or logs.
 */

export const INTERNAL_MCP_SERVERS = ["browser", "devtools", "orchestration"] as const;
export type InternalMcpServerName = (typeof INTERNAL_MCP_SERVERS)[number];

export const DEFAULT_INTERNAL_MCP_TIMEOUT_MS = 600_000;

export interface InternalMcpBridgeContext {
  threadId?: string;
  projectId?: string;
  browserSession?: string;
}

export interface ForwardMcpOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function extractRequestId(msg: unknown): string | number | null {
  if (!isObject(msg)) return null;
  const id = msg.id;
  return typeof id === "string" || typeof id === "number" || id === null ? id : null;
}

function isNotificationMessage(msg: unknown): boolean {
  if (!isObject(msg)) return false;
  if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return true;
  return msg.id === undefined && typeof msg.method === "string";
}

function sanitizeErrorText(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("[redacted]");
}

/** True when both loopback bridge env vars are configured. */
export function hasInternalMcpBridgeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NOODLECUP_SERVER_URL?.trim() && env.NOODLECUP_INTERNAL_MCP_TOKEN?.trim());
}

/** Read non-secret MCP context headers from process env with explicit overrides. */
export function resolveBridgeContextFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<InternalMcpBridgeContext> = {},
): InternalMcpBridgeContext {
  const threadId = overrides.threadId?.trim() || env.NOODLECUP_THREAD_ID?.trim() || undefined;
  const projectId = overrides.projectId?.trim() || env.NOODLECUP_PROJECT_ID?.trim() || undefined;
  const browserSession =
    overrides.browserSession?.trim() || env.NOODLECUP_BROWSER_SESSION?.trim() || undefined;
  return {
    ...(threadId ? { threadId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(browserSession ? { browserSession } : {}),
  };
}

/**
 * Forward one parsed JSON-RPC message to `POST /internal/mcp/:server`.
 * Returns the parsed JSON-RPC response, or `null` for notifications / 202/204.
 */
export async function forwardMcpMessageToBridge(
  server: InternalMcpServerName,
  message: unknown,
  env: NodeJS.ProcessEnv = process.env,
  context: InternalMcpBridgeContext = {},
  opts: ForwardMcpOptions = {},
): Promise<unknown | null> {
  if (isNotificationMessage(message)) return null;

  const baseUrlRaw = env.NOODLECUP_SERVER_URL?.trim() ?? "";
  const token = env.NOODLECUP_INTERNAL_MCP_TOKEN?.trim() ?? "";
  if (!baseUrlRaw || !token) {
    throw new Error("Internal MCP bridge env vars (NOODLECUP_SERVER_URL / NOODLECUP_INTERNAL_MCP_TOKEN) are missing");
  }

  let endpoint: string;
  try {
    const parsed = new URL(baseUrlRaw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported bridge URL protocol: ${parsed.protocol}`);
    }
    endpoint = new URL(`/internal/mcp/${server}`, parsed).toString();
  } catch {
    throw new Error("Invalid NOODLECUP_SERVER_URL for internal MCP bridge");
  }

  const resolvedCtx = resolveBridgeContextFromEnv(env, context);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  };
  if (resolvedCtx.threadId) headers["x-noodlecup-thread-id"] = resolvedCtx.threadId;
  if (resolvedCtx.projectId) headers["x-noodlecup-project-id"] = resolvedCtx.projectId;
  if (resolvedCtx.browserSession) headers["x-noodlecup-browser-session"] = resolvedCtx.browserSession;

  const timeoutMs =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.floor(opts.timeoutMs)
      : DEFAULT_INTERNAL_MCP_TIMEOUT_MS;
  const fetchFn = opts.fetchImpl ?? fetch;

  const res = await fetchFn(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 202 || res.status === 204) return null;
  const raw = await res.text();
  if (!raw.trim()) {
    if (res.ok) return null;
    return {
      jsonrpc: "2.0",
      id: extractRequestId(message),
      error: { code: -32000, message: `Internal MCP bridge HTTP ${res.status}` },
    };
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(raw);
  } catch {
    return {
      jsonrpc: "2.0",
      id: extractRequestId(message),
      error: {
        code: -32000,
        message: sanitizeErrorText(`Internal MCP bridge returned invalid JSON (HTTP ${res.status})`, token),
      },
    };
  }

  if (!res.ok) {
    if (isObject(parsedBody) && parsedBody.jsonrpc === "2.0" && "error" in parsedBody) {
      return parsedBody;
    }
    const detail =
      isObject(parsedBody) && typeof parsedBody.error === "string"
        ? parsedBody.error
        : `Internal MCP bridge HTTP ${res.status}`;
    return {
      jsonrpc: "2.0",
      id: extractRequestId(message),
      error: { code: -32000, message: sanitizeErrorText(detail, token) },
    };
  }

  return parsedBody;
}

/** Run a thin line-delimited JSON-RPC stdio loop that forwards requests to the bridge. */
export function serveStdioViaBridge(opts: {
  server: InternalMcpServerName;
  env?: NodeJS.ProcessEnv;
  context?: InternalMcpBridgeContext;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const env = opts.env ?? process.env;
  const token = env.NOODLECUP_INTERNAL_MCP_TOKEN?.trim() ?? "";
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();

  const write = (value: unknown) => {
    try {
      output.write(`${JSON.stringify(value)}\n`);
    } catch {
      /* client disconnected */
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
          write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
          return;
        }
        if (isNotificationMessage(parsed)) return;
        try {
          const response = await forwardMcpMessageToBridge(
            opts.server,
            parsed,
            env,
            opts.context ?? {},
            {
              ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
              ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
            },
          );
          if (response !== null) write(response);
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          write({
            jsonrpc: "2.0",
            id: extractRequestId(parsed),
            error: { code: -32000, message: sanitizeErrorText(rawMsg, token) },
          });
        }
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
