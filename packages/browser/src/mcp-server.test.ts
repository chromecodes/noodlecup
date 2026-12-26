import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  BrowserMcpServer,
  DEFAULT_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  TAKEOVER_REASONS,
  TOOL_DEFINITIONS,
  TOOL_NAMES,
  createMcpServer,
  type BrowserMcpServerOptions,
  type ConfirmationRequest,
} from "./mcp-server.js";
import { WebFetchError } from "./web/fetch.js";
import type {
  BrowserDriver,
  BrowserTabInfo,
  EvalOptions,
  ExtractOptions,
  ExtractResult,
  MarkdownOptions,
  MarkdownResult,
  NavigateOptions,
  OpenOptions,
  PressKeyOptions,
  ScreenshotOptions,
  ScreenshotResult,
  ScrollOptions,
  SelectOptions,
  SnapshotOptions,
  SnapshotResult,
  TakeoverRequest,
  TakeoverEvent,
  TypeOptions,
  WaitOptions,
  WaitResult,
} from "./types.js";

function tab(overrides: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
  return { id: "t1", url: "https://example.com/", title: "Example", active: true, ...overrides };
}

function makeDriver() {
  return {
    tabs: vi.fn(async (): Promise<BrowserTabInfo[]> => [tab()]),
    open: vi.fn(async (url: string, opts?: OpenOptions): Promise<BrowserTabInfo> => tab({ url, active: opts?.newTab ?? true })),
    navigate: vi.fn(
      async (opts: NavigateOptions): Promise<BrowserTabInfo> =>
        tab({ url: opts.url ?? (opts.back ? "https://back.example/" : "https://example.com/") }),
    ),
    closeTab: vi.fn(async (_tabId?: string): Promise<void> => {}),
    snapshot: vi.fn(
      async (_opts?: SnapshotOptions): Promise<SnapshotResult> => ({
        tab: tab(),
        nodes: [{ ref: "e1", role: "button", name: "Go", depth: 1 }],
        text: "Example snapshot",
      }),
    ),
    screenshot: vi.fn(
      async (_opts?: ScreenshotOptions): Promise<ScreenshotResult> => ({
        data: "iVBORw0KGgo=",
        mimeType: "image/png",
        path: "/tmp/noodlecup-shot.png",
      }),
    ),
    readMarkdown: vi.fn(
      async (_opts?: MarkdownOptions): Promise<MarkdownResult> => ({
        url: "https://example.com/",
        title: "Example",
        markdown: "# Example",
      }),
    ),
    extractTable: vi.fn(
      async (_opts?: ExtractOptions): Promise<ExtractResult> => ({
        title: "Example",
        tables: [{ title: "T", columns: ["A"], rows: [["1"]] }],
        lists: [],
        links: [],
        csv: "A\n1",
        json: '{"tables":[]}',
      }),
    ),
    click: vi.fn(async (_ref: string, _opts?: { tabId?: string }): Promise<void> => {}),
    type: vi.fn(async (_ref: string, _text: string, _opts?: TypeOptions): Promise<void> => {}),
    select: vi.fn(async (_ref: string, _value: string, _opts?: SelectOptions): Promise<void> => {}),
    scroll: vi.fn(async (_opts: ScrollOptions): Promise<void> => {}),
    pressKey: vi.fn(async (_key: string, _opts?: PressKeyOptions): Promise<void> => {}),
    wait: vi.fn(async (_opts: WaitOptions): Promise<WaitResult> => ({ matched: true })),
    evalJs: vi.fn(async (_expression: string, _opts?: EvalOptions): Promise<unknown> => ({ answer: 42 })),
    consoleLogs: vi.fn(async () => [
      { level: "error", text: "boom", timestamp: 1700000000000, url: "https://example.com/app.js", line: 3 },
    ]),
    networkErrors: vi.fn(async () => [
      { url: "https://example.com/api", method: "GET", status: 500, resourceType: "fetch", timestamp: 1700000000000 },
    ]),
    computedStyles: vi.fn(async (selector: string, properties: string[] = []) => ({
      selector,
      styles: properties.length > 0 ? Object.fromEntries(properties.map((p) => [p, "rgb(0, 0, 0)"])) : { color: "rgb(0, 0, 0)" },
    })),
    runPlaywright: vi.fn(async (script: string) => ({ ran: script })),
    requestTakeover: vi.fn(
      async (req?: TakeoverRequest): Promise<TakeoverEvent> => ({
        reason: req?.reason ?? "manual",
        message: req?.message ?? "Takeover requested",
        requestedAt: 1700000000000,
        ...(req?.tabId ? { tabId: req.tabId } : {}),
      }),
    ),
    close: vi.fn(async (): Promise<void> => {}),
  } satisfies BrowserDriver;
}

function makeServer(
  driver: BrowserDriver = makeDriver(),
  extra: Partial<BrowserMcpServerOptions> = {},
): BrowserMcpServer {
  return createMcpServer({ driver, ...extra });
}

let rpcId = 0;
async function rpc(
  server: BrowserMcpServer,
  method: string,
  params?: unknown,
): Promise<{ jsonrpc: string; id: unknown; result?: any; error?: any }> {
  rpcId += 1;
  return (await server.handleMessage({
    jsonrpc: "2.0",
    id: rpcId,
    method,
    ...(params !== undefined ? { params } : {}),
  })) as any;
}

async function call(
  server: BrowserMcpServer,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ jsonrpc: string; id: unknown; result?: any; error?: any }> {
  return rpc(server, "tools/call", { name, arguments: args });
}

describe("BrowserMcpServer protocol", () => {
  it("handles initialize, ping, notifications and tools/list", async () => {
    const server = makeServer();
    const init = await rpc(server, "initialize", { protocolVersion: "2025-03-26" });
    expect(init.result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    });
    expect(init.result.instructions).toContain("browser_snapshot");

    const defaultInit = await rpc(server, "initialize", {});
    expect(defaultInit.result.protocolVersion).toBe(DEFAULT_PROTOCOL_VERSION);
    expect((await rpc(server, "initialize")).result.protocolVersion).toBe(DEFAULT_PROTOCOL_VERSION);

    expect((await rpc(server, "ping")).result).toEqual({});
    expect(await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect((await rpc(server, "notifications/initialized")).result).toEqual({});

    const listed = await rpc(server, "tools/list");
    expect(listed.result.tools).toEqual(TOOL_DEFINITIONS);
    expect(listed.result.tools.map((t: any) => t.name)).toEqual([...TOOL_NAMES]);
    expect(listed.result.tools).toHaveLength(27);
    const waitSchema = listed.result.tools.find((t: any) => t.name === "browser_wait").inputSchema;
    expect(waitSchema.properties.timeoutMs.maximum).toBe(15_000);
    const takeover = listed.result.tools.find((t: any) => t.name === "browser_request_takeover");
    expect(takeover.inputSchema.properties.reason.enum).toEqual([...TAKEOVER_REASONS]);
    await server.close();
  });

  it("returns protocol errors for bad messages, unknown methods/tools and invalid params", async () => {
    const server = makeServer();
    expect(await server.handleMessage(42)).toMatchObject({
      id: null,
      error: { code: -32600 },
    });
    expect(await server.handleLine("not json")).toContain('"code":-32700');
    expect(await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "ping" }))).toBeNull();
    expect(await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }))).toBe(
      JSON.stringify({ jsonrpc: "2.0", id: 9, result: {} }),
    );

    expect((await rpc(server, "does/not/exist")).error).toMatchObject({ code: -32601 });
    expect((await rpc(server, "tools/call", null)).error.code).toBe(-32602);
    expect((await rpc(server, "tools/call", {})).error.code).toBe(-32602);
    expect((await rpc(server, "tools/call", { name: "nope", arguments: {} })).error.code).toBe(-32602);
    expect((await rpc(server, "tools/call", { name: "browser_click", arguments: "bad" })).error.code).toBe(-32602);
    expect((await call(server, "browser_open", {})).error.code).toBe(-32602);
    expect((await call(server, "browser_open", { url: 123 })).error.code).toBe(-32602);
    expect((await call(server, "browser_click", { ref: "" })).error.code).toBe(-32602);
    expect((await call(server, "browser_navigate", {})).error.code).toBe(-32602);
    expect((await call(server, "web_search", { query: 1 })).error.code).toBe(-32602);
    expect((await call(server, "browser_snapshot", { maxNodes: "many" })).error.code).toBe(-32602);
    expect((await call(server, "browser_wait", { timeoutMs: "soon" })).error.code).toBe(-32602);
    expect((await call(server, "browser_request_takeover", { reason: "other" })).error.code).toBe(-32602);

    const batch = await server.handleMessage([
      { jsonrpc: "2.0", id: "batch-1", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "batch-2", method: "tools/list" },
    ]);
    expect(Array.isArray(batch)).toBe(true);
    expect((batch as any[]).map((r) => r.id)).toEqual(["batch-1", "batch-2"]);
    expect(await server.handleMessage([])).toMatchObject({ error: { code: -32600 } });
    await server.close();
  });

  it("wraps driver failures in tool errors and keeps server alive", async () => {
    const driver = makeDriver();
    driver.evalJs.mockRejectedValueOnce(new Error("page crashed"));
    const server = makeServer(driver, { policy: { allowEvalJs: true } });
    const res = await call(server, "browser_eval_js", { expression: "1 + 1" });
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent).toMatchObject({ error: "execution_error", message: "page crashed" });
    expect(JSON.parse(res.result.content[0].text)).toMatchObject({ error: "execution_error" });

    const ok = await call(server, "browser_eval_js", { expression: "1 + 1" });
    expect(ok.result.isError).toBeUndefined();
    expect(ok.result.structuredContent).toEqual({ answer: 42 });
    await server.close();
  });

  it("runs newline-delimited stdio transport and closes on EOF", async () => {
    const driver = makeDriver();
    const server = createMcpServer({ driver });
    const inputLines = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      "",
      "not-json",
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_tabs_list", arguments: {} } }),
    ];
    let out = "";
    const output = {
      write(chunk: string) {
        out += chunk;
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    await server.run(Readable.from(inputLines.map((line) => `${line}\n`)) as unknown as NodeJS.ReadableStream, output);
    const lines = out.trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3);
    expect(lines[0].result.serverInfo.name).toBe(MCP_SERVER_NAME);
    expect(lines[1].error.code).toBe(-32700);
    expect(lines[2].id).toBe(2);
    expect(lines[2].result.structuredContent).toBeUndefined();
    expect(JSON.parse(lines[2].result.content[0].text)).toEqual([tab()]);
    expect(driver.tabs).toHaveBeenCalledTimes(1);
    expect(driver.close).toHaveBeenCalledTimes(1);
    await server.close();
    expect(driver.close).toHaveBeenCalledTimes(1);
  });
});

describe("BrowserMcpServer tool dispatch", () => {
  it("exposes web_search without opening or creating a browser driver", async () => {
    const searchImpl = vi.fn(async (query: string, _opts?: { limit?: number }) => ({
      query,
      provider: "fake",
      results: [{ title: "Hit", url: "https://hit.example/", snippet: "snippet" }],
    }));
    const createDriver = vi.fn(() => {
      throw new Error("driver must not be created for web_search");
    });
    const server = createMcpServer({
      createDriver,
      policy: { permissionMode: "prompt" },
      webSearchImpl: searchImpl as unknown as NonNullable<BrowserMcpServerOptions["webSearchImpl"]>,
    });
    const res = await call(server, "web_search", { query: "cats", limit: 3 });
    expect(searchImpl).toHaveBeenCalledWith("cats", { limit: 3 });
    expect(createDriver).not.toHaveBeenCalled();
    expect(res.result.isError).toBeUndefined();
    expect(res.result.structuredContent).toMatchObject({ provider: "fake", results: [{ title: "Hit" }] });

    searchImpl.mockResolvedValueOnce({
      query: "cats",
      provider: "duckduckgo",
      results: [],
      error: "bot_challenge",
      retryable: false,
    } as any);
    const failed = await call(server, "web_search", { query: "cats" });
    expect(failed.result.isError).toBe(true);
    expect(failed.result.structuredContent.error).toBe("bot_challenge");
    expect(createDriver).not.toHaveBeenCalled();
    await server.close();
  });

  it("dispatches web_fetch with policy and maps WebFetchError to tool errors", async () => {
    const driver = makeDriver();
    const fetchImpl = vi.fn(async (_url: string, _opts: any) => ({
      url: "https://example.com/",
      finalUrl: "https://example.com/",
      status: 200,
      contentType: "text/html",
      title: "Example",
      text: "# Example",
      truncated: false,
    }));
    const server = makeServer(driver, { policy: { allowedDomains: ["example.com"] }, webFetchImpl: fetchImpl as any });
    const ok = await call(server, "web_fetch", { url: "https://example.com/" });
    expect(fetchImpl).toHaveBeenCalledWith("https://example.com/", {
      policy: { allowedDomains: ["example.com"] },
    });
    expect(ok.result.structuredContent).toMatchObject({ status: 200, title: "Example" });
    expect(ok.result.isError).toBeUndefined();

    const blocked = await call(server, "web_fetch", { url: "https://other.example/" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(blocked.result.isError).toBe(true);
    expect(blocked.result.structuredContent).toMatchObject({ error: "blocked_url", code: "blocked_domain" });

    fetchImpl.mockRejectedValueOnce(new WebFetchError("network_error", "down"));
    const failed = await call(server, "web_fetch", { url: "https://example.com/down" });
    expect(failed.result.isError).toBe(true);
    expect(failed.result.structuredContent).toMatchObject({ error: "network_error", message: "down" });
    await server.close();
  });

  it("dispatches browser tools to the driver with mapped arguments", async () => {
    const driver = makeDriver();
    const server = makeServer(driver, { policy: { allowEvalJs: true } });

    const tabs = await call(server, "browser_tabs_list");
    expect(JSON.parse(tabs.result.content[0].text)).toEqual([tab()]);

    const opened = await call(server, "browser_open", { url: "https://example.com/new", newTab: true });
    expect(driver.open).toHaveBeenCalledWith("https://example.com/new", { newTab: true });
    expect(opened.result.structuredContent.url).toBe("https://example.com/new");

    await call(server, "browser_navigate", { url: "https://example.com/next", tabId: "t2" });
    expect(driver.navigate).toHaveBeenCalledWith({ tabId: "t2", url: "https://example.com/next" });
    await call(server, "browser_navigate", { back: true });
    expect(driver.navigate).toHaveBeenLastCalledWith({ back: true });

    await call(server, "browser_close", { tabId: "t2" });
    expect(driver.closeTab).toHaveBeenCalledWith("t2");
    await call(server, "browser_close");
    expect(driver.closeTab).toHaveBeenLastCalledWith(undefined);

    const snapshot = await call(server, "browser_snapshot", { tabId: "t1", maxNodes: 50, maxDepth: 4 });
    expect(driver.snapshot).toHaveBeenCalledWith({ tabId: "t1", maxNodes: 50, maxDepth: 4 });
    expect(snapshot.result.structuredContent.nodes[0].ref).toBe("e1");

    const shot = await call(server, "browser_screenshot", { fullPage: true });
    expect(driver.screenshot).toHaveBeenCalledWith({ fullPage: true });
    expect(shot.result.content[0]).toEqual({ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(JSON.parse(shot.result.content[1].text)).toEqual({
      mimeType: "image/png",
      path: "/tmp/noodlecup-shot.png",
    });
    expect(shot.result.structuredContent).toMatchObject({ path: "/tmp/noodlecup-shot.png", data: "iVBORw0KGgo=" });

    const markdown = await call(server, "browser_read_markdown", { tabId: "t1" });
    expect(driver.readMarkdown).toHaveBeenCalledWith({ tabId: "t1" });
    expect(markdown.result.structuredContent.markdown).toBe("# Example");

    const extracted = await call(server, "browser_extract_table", { selector: "main" });
    expect(driver.extractTable).toHaveBeenCalledWith({ selector: "main" });
    expect(extracted.result.structuredContent.csv).toBe("A\n1");

    await call(server, "browser_click", { ref: "e1", tabId: "t1" });
    expect(driver.click).toHaveBeenCalledWith("e1", { tabId: "t1" });

    await call(server, "browser_type", { ref: "e2", text: "hello", submit: true, tabId: "t1" });
    expect(driver.type).toHaveBeenCalledWith("e2", "hello", { tabId: "t1", submit: true });
    await call(server, "browser_type", { ref: "e2", text: "" });
    expect(driver.type).toHaveBeenLastCalledWith("e2", "", {});

    await call(server, "browser_select", { ref: "e3", value: "blue", tabId: "t1" });
    expect(driver.select).toHaveBeenCalledWith("e3", "blue", { tabId: "t1" });

    await call(server, "browser_scroll", { ref: "e4", deltaX: 10, deltaY: 200, tabId: "t1" });
    expect(driver.scroll).toHaveBeenCalledWith({
      tabId: "t1",
      refOrSelector: "e4",
      deltaX: 10,
      deltaY: 200,
    });

    await call(server, "browser_press_key", { key: "Enter", tabId: "t1" });
    expect(driver.pressKey).toHaveBeenCalledWith("Enter", { tabId: "t1" });

    const wait = await call(server, "browser_wait", { selector: "#ready", text: "Done", timeoutMs: 99_999 });
    expect(driver.wait).toHaveBeenCalledWith({ selector: "#ready", text: "Done", timeoutMs: 15_000 });
    expect(wait.result.structuredContent).toEqual({ matched: true });

    const takeover = await call(server, "browser_request_takeover", {
      reason: "captcha",
      message: "Please solve",
      tabId: "t1",
    });
    expect(driver.requestTakeover).toHaveBeenCalledWith({ reason: "captcha", message: "Please solve", tabId: "t1" });
    expect(takeover.result.structuredContent).toMatchObject({ reason: "captcha", tabId: "t1" });

    const evalResult = await call(server, "browser_eval_js", { expression: "navigator.userAgent" });
    expect(evalResult.result.structuredContent).toEqual({ answer: 42 });

    await server.close();
  });

  it("guards URLs and domains before touching the driver", async () => {
    const driver = makeDriver();
    const server = makeServer(driver, {
      policy: {
        allowedDomains: ["example.com"],
        deniedDomains: ["secret.example.com"],
        permissionMode: "full",
      },
    });
    const ssrf = await call(server, "browser_open", { url: "http://169.254.169.254/latest/meta-data/" });
    expect(ssrf.result.isError).toBe(true);
    expect(ssrf.result.structuredContent).toMatchObject({ error: "blocked_url", code: "blocked_ssrf" });
    expect(driver.open).not.toHaveBeenCalled();

    const denied = await call(server, "browser_navigate", { url: "https://secret.example.com/" });
    expect(denied.result.isError).toBe(true);
    expect(denied.result.structuredContent).toMatchObject({ error: "blocked_url", code: "blocked_domain" });
    expect(driver.navigate).not.toHaveBeenCalled();

    const scheme = await call(server, "browser_open", { url: "file:///etc/passwd" });
    expect(scheme.result.structuredContent).toMatchObject({ error: "blocked_url", code: "blocked_scheme" });

    const ok = await call(server, "browser_open", { url: "https://example.com/" });
    expect(ok.result.isError).toBeUndefined();
    expect(driver.open).toHaveBeenCalledTimes(1);
    await server.close();
  });

  it("exposes inspection tools and permission-gated Playwright execution", async () => {
    const driver = makeDriver();
    const inspection = makeServer(driver, { policy: { permissionMode: "auto" } });
    const logs = await call(inspection, "browser_console_logs", { limit: 10 });
    expect(logs.result.isError).toBeUndefined();
    expect(JSON.parse(logs.result.content[0].text)).toEqual([
      { level: "error", text: "boom", timestamp: 1700000000000, url: "https://example.com/app.js", line: 3 },
    ]);
    const errors = await call(inspection, "browser_network_errors", {});
    expect(errors.result.isError).toBeUndefined();
    expect(JSON.parse(errors.result.content[0].text)[0].status).toBe(500);
    const styles = await call(inspection, "browser_computed_styles", {
      selector: ".card",
      properties: ["color", "display"],
    });
    expect(styles.result.isError).toBeUndefined();
    expect(driver.computedStyles).toHaveBeenCalledWith(".card", ["color", "display"], {});
    expect(styles.result.structuredContent).toEqual({
      selector: ".card",
      styles: { color: "rgb(0, 0, 0)", display: "rgb(0, 0, 0)" },
    });
    expect((await call(inspection, "browser_computed_styles", {})).error.code).toBe(-32602);
    expect((await call(inspection, "browser_computed_styles", { selector: ".x", properties: "color" })).error.code).toBe(-32602);

    const gated = await call(inspection, "browser_run_playwright", { script: "return 1" });
    expect(gated.result.isError).toBe(true);
    expect(gated.result.structuredContent).toMatchObject({ error: "eval_requires_permission" });
    expect(driver.runPlaywright).not.toHaveBeenCalled();
    await inspection.close();

    const allowed = makeServer(driver, { policy: { permissionMode: "auto", allowEvalJs: true } });
    const ran = await call(allowed, "browser_run_playwright", { script: "return await page.title()" });
    expect(ran.result.isError).toBeUndefined();
    expect(driver.runPlaywright).toHaveBeenCalledWith("return await page.title()", {});
    expect(ran.result.structuredContent).toEqual({ ran: "return await page.title()" });
    await allowed.close();
  });

  it("gates browser_eval_js unless allowEvalJs or full permission mode", async () => {
    const driver = makeDriver();
    const autoServer = makeServer(driver, { policy: { permissionMode: "auto" } });
    const gated = await call(autoServer, "browser_eval_js", { expression: "1+1" });
    expect(gated.result.isError).toBe(true);
    expect(gated.result.structuredContent).toMatchObject({ error: "eval_requires_permission" });
    expect(driver.evalJs).not.toHaveBeenCalled();
    await autoServer.close();

    const promptServer = makeServer(driver, { policy: { permissionMode: "prompt" } });
    const promptGated = await call(promptServer, "browser_eval_js", { expression: "1+1" });
    expect(promptGated.result.structuredContent).toMatchObject({ error: "eval_requires_permission" });
    await promptServer.close();

    const allowedServer = makeServer(driver, { policy: { permissionMode: "auto", allowEvalJs: true } });
    const allowed = await call(allowedServer, "browser_eval_js", { expression: "1+1" });
    expect(allowed.result.isError).toBeUndefined();
    expect(driver.evalJs).toHaveBeenCalledTimes(1);
    await allowedServer.close();

    const fullServer = makeServer(driver, { policy: { permissionMode: "full" } });
    const full = await call(fullServer, "browser_eval_js", { expression: "2+2" });
    expect(full.result.isError).toBeUndefined();
    expect(driver.evalJs).toHaveBeenCalledTimes(2);
    await fullServer.close();
  });

  it("prompts for interact tools in prompt mode and honours confirmation callbacks", async () => {
    const driver = makeDriver();
    const prompts: ConfirmationRequest[] = [];
    let approve = false;
    const server = makeServer(driver, {
      policy: { permissionMode: "prompt" },
      confirm: async (req) => {
        prompts.push(req);
        return approve;
      },
    });

    const denied = await call(server, "browser_click", { ref: "e1" });
    expect(denied.result.isError).toBe(true);
    expect(denied.result.structuredContent.error).toBe("confirmation_required");
    expect(prompts[0]).toMatchObject({ tool: "browser_click", risk: "interact", requiresConfirmation: true });
    expect(driver.click).not.toHaveBeenCalled();

    approve = true;
    const allowed = await call(server, "browser_click", { ref: "e1" });
    expect(allowed.result.isError).toBeUndefined();
    expect(driver.click).toHaveBeenCalledWith("e1", {});

    const noCallbackServer = makeServer(driver, { policy: { permissionMode: "prompt" } });
    const noCallback = await call(noCallbackServer, "browser_type", { ref: "e2", text: "hi" });
    expect(noCallback.result.structuredContent.error).toBe("confirmation_required");
    expect(driver.type).not.toHaveBeenCalled();
    await server.close();
    await noCallbackServer.close();
  });

  it("auto-allows normal interactions but confirms risky payment/delete/auth-submit actions", async () => {
    const driver = makeDriver();
    const server = makeServer(driver, { policy: { permissionMode: "auto" } });
    const normal = await call(server, "browser_click", { ref: "e1" });
    expect(normal.result.isError).toBeUndefined();
    expect(driver.click).toHaveBeenCalledTimes(1);

    const deleteCall = await call(server, "browser_click", { ref: "Delete account" });
    expect(deleteCall.result.isError).toBe(true);
    expect(deleteCall.result.structuredContent).toMatchObject({
      error: "confirmation_required",
      reasons: ["delete"],
    });
    expect(driver.click).toHaveBeenCalledTimes(1);

    const authCall = await call(server, "browser_type", {
      ref: "e2",
      text: "hunter2-password",
      submit: true,
    });
    expect(authCall.result.isError).toBe(true);
    expect(authCall.result.structuredContent.reasons).toContain("auth_submit");

    const confirmedServer = makeServer(driver, {
      policy: { permissionMode: "auto" },
      confirm: (req) => req.reasons.includes("delete"),
    });
    const confirmed = await call(confirmedServer, "browser_click", { ref: "Delete account" });
    expect(confirmed.result.isError).toBeUndefined();
    expect(driver.click).toHaveBeenCalledTimes(2);

    const fullServer = makeServer(driver, { policy: { permissionMode: "full" } });
    const full = await call(fullServer, "browser_click", { ref: "Delete account" });
    expect(full.result.isError).toBeUndefined();
    expect(driver.click).toHaveBeenCalledTimes(3);
    await server.close();
    await confirmedServer.close();
    await fullServer.close();
  });

  it("supports compact snapshots, @eN ref lookup, and stale-ref invalidation on navigation", async () => {
    const driver = makeDriver();
    const server = makeServer(driver, { policy: { permissionMode: "auto" } });
    const snap = await call(server, "browser_snapshot", { compact: true, tabId: "t1" });
    expect(driver.snapshot).toHaveBeenCalledWith({ tabId: "t1" });
    const structured = snap.result.structuredContent;
    expect(structured.compact).toBe('@e1 button "Go"');
    expect(structured.nodes[0].ref).toBe("@e1");
    expect(structured.nodeCount).toBe(1);
    expect(snap.result.content[0].text).toBe(structured.compact);

    await call(server, "browser_click", { ref: "@e1", tabId: "t1" });
    expect(driver.click).toHaveBeenLastCalledWith("e1", { tabId: "t1" });
    await call(server, "browser_type", { ref: "@e1", text: "x" });
    expect(driver.type).toHaveBeenLastCalledWith("e1", "x", {});
    await call(server, "browser_select", { ref: "e1", value: "blue" });
    expect(driver.select).toHaveBeenLastCalledWith("e1", "blue", {});

    await call(server, "browser_navigate", { url: "https://example.com/next", tabId: "t1" });
    const stale = await call(server, "browser_click", { ref: "@e1", tabId: "t1" });
    expect(stale.result.isError).toBe(true);
    expect(stale.result.structuredContent).toMatchObject({ error: "stale_ref", code: "stale_ref" });
    expect(driver.click).toHaveBeenCalledTimes(1);

    const refreshed = await call(server, "browser_snapshot", { compact: true, tabId: "t1" });
    expect(refreshed.result.isError).toBeUndefined();
    await call(server, "browser_click", { ref: "@e1", tabId: "t1" });
    expect(driver.click).toHaveBeenCalledTimes(2);

    // A new open/close also invalidates previously captured refs.
    await call(server, "browser_open", { url: "https://example.com/next" });
    const staleAfterOpen = await call(server, "browser_type", { ref: "@e1", text: "y" });
    expect(staleAfterOpen.result.structuredContent).toMatchObject({ error: "stale_ref" });
    await server.close();
  });

  it("exposes WebMCP list/call tools with honest unsupported fallbacks", async () => {
    const plain = makeDriver();
    const unsupported = makeServer(plain);
    const list = await call(unsupported, "browser_webmcp_list");
    expect(list.result.isError).toBeUndefined();
    expect(list.result.structuredContent).toEqual({ supported: false, tools: [] });
    const unsupportedCall = await call(unsupported, "browser_webmcp_call", {
      name: "reorder",
      args: { id: 3 },
    });
    expect(unsupportedCall.result.isError).toBeUndefined();
    expect(unsupportedCall.result.structuredContent).toMatchObject({
      ok: false,
      supported: false,
      tool: "reorder",
    });
    expect((await call(unsupported, "browser_webmcp_call", {})).error.code).toBe(-32602);
    expect((await call(unsupported, "browser_webmcp_call", { name: "reorder", args: [] })).error.code).toBe(
      -32602,
    );
    await unsupported.close();

    const driver = {
      ...makeDriver(),
      webmcpList: vi.fn(async (): Promise<{ supported: boolean; tools: { name: string; description?: string }[] }> => ({
        supported: true,
        tools: [{ name: "reorder", description: "Reorder items" }],
      })),
      webmcpCall: vi.fn(
        async (
          name: string,
          args?: Record<string, unknown>,
          opts?: { tabId?: string },
        ): Promise<{ ok: boolean; supported: boolean; tool: string; result?: unknown }> => ({
          ok: true,
          supported: true,
          tool: name,
          result: { args, tabId: opts?.tabId },
        }),
      ),
    } satisfies BrowserDriver;
    const server = makeServer(driver, { policy: { permissionMode: "auto" } });
    const listed = await call(server, "browser_webmcp_list", { tabId: "t1" });
    expect(listed.result.structuredContent).toEqual({
      supported: true,
      tools: [{ name: "reorder", description: "Reorder items" }],
    });
    expect(driver.webmcpList).toHaveBeenCalledWith({ tabId: "t1" });

    const called = await call(server, "browser_webmcp_call", {
      name: "reorder",
      args: { id: 3 },
      tabId: "t1",
    });
    expect(called.result.isError).toBeUndefined();
    expect(called.result.structuredContent).toEqual({
      ok: true,
      supported: true,
      tool: "reorder",
      result: { args: { id: 3 }, tabId: "t1" },
    });
    expect(driver.webmcpCall).toHaveBeenCalledWith("reorder", { id: 3 }, { tabId: "t1" });
    await server.close();
  });

  it("uses injected driver registry/session key and handles missing driver errors", async () => {
    const driver = makeDriver();
    const createDriver = vi.fn((_key: string) => driver);
    const server = createMcpServer({ createDriver, sessionKey: "session-xyz", policy: { permissionMode: "auto" } });
    await call(server, "browser_tabs_list");
    expect(createDriver).toHaveBeenCalledWith("session-xyz");
    await server.close();
    expect(driver.close).toHaveBeenCalledTimes(1);

    const brokenDriver = makeDriver();
    brokenDriver.tabs.mockRejectedValueOnce(new Error("no browser"));
    const broken = new BrowserMcpServer({ driver: brokenDriver });
    const res = await call(broken, "browser_tabs_list");
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent.error).toBe("execution_error");
    await broken.close();
  });
});
