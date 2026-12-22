/**
 * Minimal ambient Chrome/Edge MV3 API types used by @noodlecup/extension.
 * Avoids adding @types/chrome as a dependency (zero runtime/dev dependency build).
 */

interface ChromeEvent<Listener extends (...args: any[]) => any> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
  hasListener(listener: Listener): boolean;
}

declare namespace ChromeExt {
  interface Tab {
    id?: number;
    windowId?: number;
    url?: string;
    pendingUrl?: string;
    title?: string;
    active: boolean;
    status?: string;
  }

  interface TabsApi {
    query(queryInfo: {
      active?: boolean;
      lastFocusedWindow?: boolean;
      currentWindow?: boolean;
      windowType?: string;
    }): Promise<Tab[]>;
    get(tabId: number): Promise<Tab>;
    create(props: { url?: string; active?: boolean }): Promise<Tab>;
    update(tabId: number, props: { url?: string; active?: boolean }): Promise<Tab>;
    remove(tabId: number): Promise<void>;
    reload(tabId: number, props?: { bypassCache?: boolean }): Promise<void>;
    goBack(tabId: number): Promise<void>;
    goForward(tabId: number): Promise<void>;
    onUpdated: ChromeEvent<(tabId: number, changeInfo: { status?: string; url?: string }, tab: Tab) => void>;
    onRemoved: ChromeEvent<(tabId: number, removeInfo: { windowId?: number; isWindowClosing?: boolean }) => void>;
  }

  interface InjectionTarget {
    tabId: number;
    allFrames?: boolean;
    frameIds?: number[];
  }

  interface InjectionResult<T> {
    frameId: number;
    result?: T;
    error?: string;
  }

  interface ScriptingApi {
    executeScript<T = unknown>(injection: {
      target: InjectionTarget;
      func: (...args: any[]) => unknown;
      args?: unknown[];
      world?: "ISOLATED" | "MAIN";
      injectImmediately?: boolean;
    }): Promise<Array<InjectionResult<T>>>;
  }

  interface Debuggee {
    tabId?: number;
    extensionId?: string;
    targetId?: string;
  }

  interface DebuggerApi {
    attach(target: Debuggee, requiredVersion: string): Promise<void>;
    detach(target: Debuggee): Promise<void>;
    sendCommand(target: Debuggee, method: string, commandParams?: Record<string, unknown>): Promise<any>;
    onDetach: ChromeEvent<(source: Debuggee, reason: string) => void>;
    onEvent: ChromeEvent<(source: Debuggee, method: string, params?: any) => void>;
  }

  interface StorageArea {
    get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, any>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
  }

  interface StorageApi {
    local: StorageArea;
    onChanged: ChromeEvent<
      (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
    >;
  }

  interface NotificationOptions {
    type: "basic";
    iconUrl: string;
    title: string;
    message: string;
    priority?: number;
  }

  interface NotificationsApi {
    create(notificationId: string, options: NotificationOptions): Promise<string>;
    clear(notificationId: string): Promise<boolean>;
  }

  interface MessageSender {
    tab?: Tab;
    url?: string;
    id?: string;
  }

  interface RuntimeApi {
    lastError: { message?: string } | undefined;
    onMessage: ChromeEvent<
      (message: unknown, sender: MessageSender, sendResponse: (response?: unknown) => void) => boolean | void
    >;
    onInstalled: ChromeEvent<(details: { reason: string }) => void>;
    onSuspend: ChromeEvent<() => void>;
    sendMessage(message: unknown): Promise<unknown>;
    getURL(path: string): string;
  }

  interface ActionApi {
    setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
  }
}

interface ChromeGlobal {
  tabs: ChromeExt.TabsApi;
  scripting: ChromeExt.ScriptingApi;
  debugger: ChromeExt.DebuggerApi;
  storage: ChromeExt.StorageApi;
  notifications: ChromeExt.NotificationsApi;
  runtime: ChromeExt.RuntimeApi;
  action: ChromeExt.ActionApi;
}

declare const chrome: ChromeGlobal;
