import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CdpActions } from "./cdp-actions.js";
import { BRIDGE_ERROR_CODES, BridgeRpcError } from "./protocol.js";

interface FakeTab {
  id: number;
  windowId?: number;
  url: string;
  title: string;
  active: boolean;
  status?: string;
}

interface PendingCommand {
  tabId: number;
  method: string;
  params: Record<string, unknown> | undefined;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
}

type TabUpdatedListener = (tabId: number, changeInfo: { status?: string; url?: string }, tab: FakeTab) => void;

function createFakeChrome(options: {
  tabs?: FakeTab[];
  scriptingFail?: boolean;
  autoCompleteNavigation?: boolean;
} = {}) {
  const tabs: FakeTab[] = (
    options.tabs ?? [
      { id: 1, url: "https://example.com/active", title: "Active page", active: true, status: "complete" },
      { id: 2, url: "https://example.com/other", title: "Other page", active: false, status: "complete" },
    ]
  ).map((tab) => ({ ...tab }));

  const updatedListeners = new Set<TabUpdatedListener>();
  const emitUpdated = (tab: FakeTab, changeInfo: { status?: string; url?: string }) => {
    for (const listener of [...updatedListeners]) listener(tab.id, changeInfo, { ...tab });
  };

  const findTab = (tabId: number): FakeTab => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) throw new Error(`No tab with id ${tabId}`);
    return tab;
  };

  const attach = vi.fn(async (_target: { tabId?: number }, _version: string) => {});
  const detach = vi.fn(async (_target: { tabId?: number }) => {});
  const sendCommand = vi.fn(
    async (
      target: { tabId?: number },
      method: string,
      params?: Record<string, unknown>,
    ): Promise<any> => {
      if (method === "Page.captureScreenshot") return { data: "iVBORw0KGgo=" };
      if (method === "Page.getLayoutMetrics") {
        return { cssContentSize: { width: 640, height: 480 } };
      }
      if (method === "Runtime.evaluate") {
        return { result: { value: params?.returnByValue ? 42 : undefined } };
      }
      return {};
    },
  );

  const executeScript = vi.fn(
    async (injection: {
      target: { tabId: number };
      func: unknown;
      args?: unknown[];
    }): Promise<Array<{ frameId: number; result?: unknown }>> => {
      void injection;
      if (options.scriptingFail) {
        throw new Error(
          "Cannot access contents of the page. Extension manifest must request permission to access the respective host.",
        );
      }
      return [{ frameId: 0, result: true }];
    },
  );

  const chrome = {
    tabs: {
      query: vi.fn(async (query: { active?: boolean }) => {
        if (query.active === true) return tabs.filter((tab) => tab.active).map((tab) => ({ ...tab }));
        return tabs.map((tab) => ({ ...tab }));
      }),
      get: vi.fn(async (tabId: number) => ({ ...findTab(tabId) })),
      create: vi.fn(async (props: { url?: string; active?: boolean }) => {
        const tab: FakeTab = {
          id: tabs.length + 1,
          url: props.url ?? "about:blank",
          title: "",
          active: props.active !== false,
          status: "complete",
        };
        tabs.push(tab);
        return { ...tab };
      }),
      update: vi.fn(async (tabId: number, props: { url?: string; active?: boolean }) => {
        const tab = findTab(tabId);
        if (props.url !== undefined) {
          tab.url = props.url;
          tab.status = "loading";
          if (options.autoCompleteNavigation) {
            setTimeout(() => {
              tab.status = "complete";
              emitUpdated(tab, { status: "complete", url: tab.url });
            }, 0);
          }
        }
        if (props.active !== undefined) tab.active = props.active;
        return { ...tab };
      }),
      remove: vi.fn(async (tabId: number) => {
        const index = tabs.findIndex((tab) => tab.id === tabId);
        if (index >= 0) tabs.splice(index, 1);
      }),
      reload: vi.fn(async (tabId: number) => {
        const tab = findTab(tabId);
        tab.status = "loading";
        if (options.autoCompleteNavigation) {
          setTimeout(() => {
            tab.status = "complete";
            emitUpdated(tab, { status: "complete" });
          }, 0);
        }
      }),
      goBack: vi.fn(async () => {}),
      goForward: vi.fn(async () => {}),
      onUpdated: {
        addListener: vi.fn((listener: TabUpdatedListener) => {
          updatedListeners.add(listener);
        }),
        removeListener: vi.fn((listener: TabUpdatedListener) => {
          updatedListeners.delete(listener);
        }),
        hasListener: vi.fn(() => false),
      },
    },
    scripting: { executeScript },
    debugger: {
      attach,
      detach,
      sendCommand,
      onDetach: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) },
    },
  };

  return { chrome, tabs, attach, detach, sendCommand, executeScript };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("CdpActions", () => {
  let fake: ReturnType<typeof createFakeChrome>;
  let originalChrome: unknown;

  beforeEach(() => {
    originalChrome = (globalThis as { chrome?: unknown }).chrome;
  });

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  });

  it("restricts tabs/actions to the active tab by default and allows all tabs when disabled", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();

    expect(actions.isActiveTabOnly).toBe(true);
    expect(await actions.tabs()).toEqual([
      { id: "1", url: "https://example.com/active", title: "Active page", active: true },
    ]);

    actions.setActiveTabOnly(false);
    const all = await actions.tabs();
    expect(all.map((tab) => tab.id)).toEqual(["1", "2"]);
    expect(all[1]).toMatchObject({ id: "2", active: false });

    actions.setActiveTabOnly(true);
    await expect(actions.click("e1", { tabId: "2" })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    expect(fake.executeScript).not.toHaveBeenCalled();
    expect(fake.sendCommand).not.toHaveBeenCalled();
  });

  it("dispatches coordinate clicks through Input.dispatchMouseEvent and always detaches", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();
    actions.setActiveTabOnly(false);

    await actions.clickAt(120.5, -4, { tabId: "2" });
    expect(fake.attach).toHaveBeenCalledWith({ tabId: 2 }, "1.3");
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 2 },
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 120.5, y: 0 },
    );
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 2 },
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: 120.5, y: 0, button: "left", buttons: 1, clickCount: 1 },
    );
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 2 },
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: 120.5, y: 0, button: "left", buttons: 0, clickCount: 1 },
    );
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 2 });
    expect(fake.detach).toHaveBeenCalledTimes(1);

    await expect(actions.handleRpc("browser/clickAt", { x: 1 })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await expect(actions.handleRpc("browser/clickAt", { x: "1", y: 2 })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
  });

  it("dispatches coordinate wheel scrolls and focused typing through chrome.debugger", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();
    actions.setActiveTabOnly(false);

    await actions.wheelAt(30, 40, 0, 120, { tabId: "2" });
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 2 },
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x: 30, y: 40, deltaX: 0, deltaY: 120 },
    );
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 2 });

    fake.sendCommand.mockClear?.();
    await actions.typeText("hello world", { tabId: "2" });
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 2 },
      "Input.insertText",
      { text: "hello world" },
    );

    // RPC validation: wheelAt needs numeric x/y; typeText needs text.
    await expect(actions.handleRpc("browser/wheelAt", { y: 1 })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await expect(actions.handleRpc("browser/typeText", {})).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await actions.handleRpc("browser/wheelAt", { x: 1, y: 2, deltaX: 0, deltaY: 60, tabId: "2" });
    await actions.handleRpc("browser/typeText", { text: "ok", tabId: "2" });
  });

  it("runs evalJs and screenshots through chrome.debugger and always detaches", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();

    await expect(actions.evalJs("6 * 7")).resolves.toBe(42);
    expect(fake.attach).toHaveBeenCalledWith({ tabId: 1 }, "1.3");
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 1 },
      "Runtime.evaluate",
      expect.objectContaining({ expression: "6 * 7", awaitPromise: true, returnByValue: true, userGesture: true }),
    );
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 1 });
    expect(fake.detach).toHaveBeenCalledTimes(1);

    fake.sendCommand.mockClear();
    const shot = await actions.screenshot({ fullPage: true });
    expect(shot).toEqual({ data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(fake.sendCommand).toHaveBeenCalledWith({ tabId: 1 }, "Page.getLayoutMetrics", {});
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 1 },
      "Page.captureScreenshot",
      expect.objectContaining({
        format: "png",
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: 640, height: 480, scale: 1 },
      }),
    );
    expect(fake.detach).toHaveBeenCalledTimes(2);
  });

  it("falls back to chrome.debugger Runtime.evaluate when scripting cannot access the page", async () => {
    fake = createFakeChrome({ scriptingFail: true });
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();

    await actions.click("e1");
    expect(fake.executeScript).toHaveBeenCalledTimes(1);
    expect(fake.attach).toHaveBeenCalledWith({ tabId: 1 }, "1.3");
    expect(fake.sendCommand).toHaveBeenCalledWith(
      { tabId: 1 },
      "Runtime.evaluate",
      expect.objectContaining({
        awaitPromise: true,
        returnByValue: true,
        expression: expect.stringContaining(`[data-noodlecup-ref=\\"e1\\"]`),
      }),
    );
    expect(fake.detach).toHaveBeenCalledTimes(1);

    fake.sendCommand.mockClear();
    fake.detach.mockClear();
    const shot = await actions.screenshot();
    expect(shot.mimeType).toBe("image/png");
    expect(fake.detach).toHaveBeenCalledTimes(1);
  });

  it("reference-counts concurrent debugger operations and detaches once when the last finishes", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const pending: PendingCommand[] = [];
    fake.sendCommand.mockImplementation((target, method, params) => {
      return new Promise<any>((resolve, reject) => {
        pending.push({ tabId: target.tabId ?? -1, method, params, resolve, reject });
      });
    });
    const actions = new CdpActions();

    const first = actions.evalJs("1");
    const second = actions.evalJs("2");
    await flushMicrotasks();
    expect(fake.attach).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(2);
    expect(fake.detach).not.toHaveBeenCalled();

    const firstCommand = pending.find((command) => command.params?.expression === "1");
    const secondCommand = pending.find((command) => command.params?.expression === "2");
    expect(firstCommand).toBeDefined();
    expect(secondCommand).toBeDefined();

    firstCommand!.resolve({ result: { value: 1 } });
    await expect(first).resolves.toBe(1);
    expect(fake.detach).not.toHaveBeenCalled();

    secondCommand!.resolve({ result: { value: 2 } });
    await expect(second).resolves.toBe(2);
    expect(fake.detach).toHaveBeenCalledTimes(1);
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 1 });
  });

  it("detachAll force-detaches in-flight debugger targets (pause / disconnect safety)", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const deferred: { resolveCommand?: (value: any) => void } = {};
    fake.sendCommand.mockImplementation(() => {
      return new Promise<any>((resolve) => {
        deferred.resolveCommand = resolve;
      });
    });
    const actions = new CdpActions();

    const inFlight = actions.evalJs("1");
    await flushMicrotasks();
    expect(fake.attach).toHaveBeenCalledTimes(1);
    await actions.detachAll();
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 1 });
    deferred.resolveCommand?.({ result: { value: 1 } });
    await expect(inFlight).resolves.toBe(1);
    // The operation's own cleanup must not detach a second time after detachAll.
    expect(fake.detach).toHaveBeenCalledTimes(1);
  });

  it("dispatches validated JSON-RPC methods and rejects unknown or malformed requests", async () => {
    fake = createFakeChrome();
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const actions = new CdpActions();

    await expect(actions.handleRpc("browser/tabs", {})).resolves.toHaveLength(1);
    await expect(actions.handleRpc("browser/dumpCookies", {})).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.methodNotFound,
    });
    await expect(actions.handleRpc("browser/click", {})).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await expect(actions.handleRpc("browser/requestTakeover", { reason: "bogus" })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await expect(actions.handleRpc("browser/open", { url: "file:///etc/passwd" })).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    await expect(actions.handleRpc("browser/navigate", null)).resolves.toMatchObject({ id: "1" });
    await expect(actions.evalJs("x")).resolves.toBe(42);
    const error = await actions.handleRpc("browser/type", []).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(BridgeRpcError);
  });

  it("navigates with URL validation, waits for completion and reports takeover events", async () => {
    fake = createFakeChrome({ autoCompleteNavigation: true });
    (globalThis as { chrome?: unknown }).chrome = fake.chrome;
    const takeovers: unknown[] = [];
    const actions = new CdpActions({ onTakeover: (event) => void takeovers.push(event) });

    const result = await actions.navigate({ url: "https://example.com/next" });
    expect(result).toMatchObject({ id: "1", url: "https://example.com/next", title: "Active page" });
    expect(fake.chrome.tabs.onUpdated.addListener).toHaveBeenCalledTimes(1);
    expect(fake.chrome.tabs.onUpdated.removeListener).toHaveBeenCalledTimes(1);

    await expect(actions.open("javascript:alert(1)")).rejects.toMatchObject({
      code: BRIDGE_ERROR_CODES.invalidParams,
    });
    const opened = await actions.open("https://example.com/opened");
    expect(opened.url).toBe("https://example.com/opened");

    await actions.requestTakeover({ reason: "captcha" });
    expect(takeovers).toHaveLength(1);
    expect(takeovers[0]).toMatchObject({
      reason: "captcha",
      tabId: "1",
      url: "https://example.com/opened",
      message: expect.stringMatching(/CAPTCHA/i),
    });
  });
});
