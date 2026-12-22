/**
 * MV3 service worker: wires the pure BridgeClient state machine to CdpActions,
 * chrome.storage.local config, chrome.notifications for human takeover, and
 * popup runtime messages. Never logs or echoes the pairing token.
 */

import {
  BRIDGE_DEFAULT_SERVER_URL,
  isLoopbackBridgeUrl,
} from "./protocol.js";
import { BridgeClient, BridgeClientError, type BridgeClientState, type BridgeStateDetail } from "./bridge-client.js";
import { CdpActions } from "./cdp-actions.js";
import type { BrowserTabInfo, TakeoverEvent } from "../../../packages/browser/src/types.js";

export const EXTENSION_VERSION = "0.1.0";

interface StoredConfig {
  serverUrl: string;
  token: string;
  activeTabOnly: boolean;
  paused: boolean;
  enabled: boolean;
}

interface PublicStatus {
  state: BridgeClientState;
  detail: BridgeStateDetail;
  lastError?: string;
  sessionId: string | null;
  paused: boolean;
  activeTabOnly: boolean;
  serverUrl: string;
  enabled: boolean;
}

const STORAGE_KEYS = ["serverUrl", "token", "activeTabOnly", "paused", "enabled"] as const;

let config: StoredConfig | null = null;
let client: BridgeClient | null = null;
let state: BridgeClientState = "idle";
let stateDetail: BridgeStateDetail = {};
let lastError: string | undefined;
let sessionId: string | null = null;
let initPromise: Promise<void> | null = null;

async function handleTakeover(event: TakeoverEvent): Promise<void> {
  try {
    await chrome.notifications.create(`noodlecup-takeover-${Date.now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon128.png"),
      title: "Noodlecup needs you in the browser",
      message: event.message,
      priority: 2,
    });
  } catch {
    /* notifications are best-effort; the RPC result still carries the event */
  }
  try {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#18181b" });
  } catch {
    /* badge is best-effort */
  }
}

const actions = new CdpActions({
  activeTabOnly: true,
  onTakeover: handleTakeover,
});

async function readConfig(): Promise<StoredConfig> {
  const stored = await chrome.storage.local.get([...STORAGE_KEYS]);
  return {
    serverUrl: typeof stored.serverUrl === "string" ? stored.serverUrl : BRIDGE_DEFAULT_SERVER_URL,
    token: typeof stored.token === "string" ? stored.token : "",
    activeTabOnly: stored.activeTabOnly !== false,
    paused: stored.paused === true,
    enabled: stored.enabled === true,
  };
}

function redact(text: string): string {
  const token = config?.token;
  if (!token) return text;
  return text.split(token).join("[redacted]");
}

function publicStatus(): PublicStatus {
  const current = config;
  const mergedError = lastError ?? stateDetail.lastError;
  return {
    state,
    detail: {
      ...stateDetail,
      ...(mergedError !== undefined ? { lastError: mergedError } : {}),
      ...(sessionId ? { sessionId } : {}),
    },
    ...(mergedError !== undefined ? { lastError: mergedError } : {}),
    sessionId: sessionId ?? stateDetail.sessionId ?? null,
    paused: current?.paused ?? false,
    activeTabOnly: current?.activeTabOnly ?? true,
    serverUrl: current?.serverUrl ?? BRIDGE_DEFAULT_SERVER_URL,
    enabled: current?.enabled ?? false,
  };
}

function broadcastState(): void {
  try {
    const result = chrome.runtime.sendMessage({ type: "bridge:state", status: publicStatus() });
    if (result && typeof (result as Promise<unknown>).catch === "function") {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch {
    /* no popup listening is expected */
  }
}

async function updateBadge(nextState: BridgeClientState): Promise<void> {
  try {
    const text = nextState === "paused" ? "II" : nextState === "auth_rejected" ? "!" : nextState === "connected" ? "" : "";
    await chrome.action.setBadgeText({ text });
    if (nextState === "paused" || nextState === "auth_rejected") {
      await chrome.action.setBadgeBackgroundColor({ color: "#18181b" });
    }
  } catch {
    /* badge updates are best-effort */
  }
}

function applyClientState(nextState: BridgeClientState, detail: BridgeStateDetail): void {
  state = nextState;
  stateDetail = detail;
  if (nextState === "connected") {
    lastError = undefined;
    sessionId = detail.sessionId ?? client?.currentSessionId ?? null;
  } else {
    if (detail.lastError !== undefined) lastError = detail.lastError;
    if (nextState === "idle" || nextState === "paused" || nextState === "auth_rejected") {
      sessionId = null;
    }
  }
  if (nextState !== "connected") {
    void actions.detachAll();
  }
  void updateBadge(nextState);
  broadcastState();
}

function createClient(cfg: StoredConfig): BridgeClient {
  const bridge = new BridgeClient({
    url: cfg.serverUrl,
    token: cfg.token,
    extensionVersion: EXTENSION_VERSION,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "NoodlecupExtension",
    rpcHandler: (method, params) => actions.handleRpc(method, params),
    onStateChange: (nextState, detail) => applyClientState(nextState, detail),
    onEvent: () => {},
  });
  return bridge;
}

async function ensureInit(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      config = await readConfig();
      actions.setActiveTabOnly(config.activeTabOnly);
      if (config.paused) {
        state = "paused";
        await updateBadge("paused");
        return;
      }
      if (config.enabled && config.token.trim().length > 0 && isLoopbackBridgeUrl(config.serverUrl)) {
        client = createClient(config);
        client.connect();
      } else {
        state = "idle";
      }
    })();
  }
  await initPromise;
}

async function destroyClient(): Promise<void> {
  if (client) {
    client.disconnect();
    client = null;
  }
  await actions.detachAll();
}

async function connectWith(cfg: StoredConfig): Promise<PublicStatus> {
  await ensureInit();
  if (!isLoopbackBridgeUrl(cfg.serverUrl)) {
    throw new BridgeClientError("Server URL must be a loopback ws:// or wss:// URL");
  }
  config = cfg;
  actions.setActiveTabOnly(cfg.activeTabOnly);
  await chrome.storage.local.set({
    serverUrl: cfg.serverUrl,
    token: cfg.token,
    activeTabOnly: cfg.activeTabOnly,
    paused: cfg.paused,
    enabled: cfg.enabled,
  });
  await destroyClient();
  lastError = undefined;
  sessionId = null;
  if (cfg.paused) {
    state = "paused";
    await updateBadge("paused");
    broadcastState();
    return publicStatus();
  }
  if (!cfg.enabled || cfg.token.trim().length === 0) {
    state = "idle";
    broadcastState();
    return publicStatus();
  }
  client = createClient(cfg);
  const started = client.connect();
  if (!started) {
    lastError = client.lastError ?? "Failed to connect";
    state = client.currentState;
    throw new BridgeClientError(lastError);
  }
  state = client.currentState;
  broadcastState();
  return publicStatus();
}

async function handleMessage(raw: unknown): Promise<unknown> {
  await ensureInit();
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "invalid_message" };
  const message = raw as Record<string, unknown>;
  const type = message.type;
  if (typeof type !== "string") return { ok: false, error: "invalid_message" };

  if (type === "bridge:getState") {
    return { ok: true, status: publicStatus() };
  }

  if (type === "bridge:connect") {
    const serverUrl = typeof message.serverUrl === "string" ? message.serverUrl.trim() : "";
    const token = typeof message.token === "string" ? message.token : "";
    if (!isLoopbackBridgeUrl(serverUrl)) {
      return { ok: false, error: "Server URL must be a loopback ws:// or wss:// URL" };
    }
    if (token.trim().length === 0) {
      return { ok: false, error: "Pairing token is required" };
    }
    const base = config ?? (await readConfig());
    if (base.paused) {
      return { ok: false, error: "Bridge is paused. Resume it before connecting." };
    }
    const next: StoredConfig = {
      ...base,
      serverUrl,
      token,
      enabled: true,
      paused: false,
    };
    const status = await connectWith(next);
    return { ok: true, status };
  }

  if (type === "bridge:disconnect") {
    const base = config ?? (await readConfig());
    config = { ...base, enabled: false };
    await chrome.storage.local.set({ enabled: false });
    await destroyClient();
    state = "idle";
    lastError = undefined;
    sessionId = null;
    stateDetail = {};
    await updateBadge("idle");
    broadcastState();
    return { ok: true, status: publicStatus() };
  }

  if (type === "bridge:pause") {
    if (typeof message.paused !== "boolean") return { ok: false, error: "paused must be a boolean" };
    const paused = message.paused;
    const base = config ?? (await readConfig());
    config = { ...base, paused };
    await chrome.storage.local.set({ paused });
    if (paused) {
      if (client) {
        // Best-effort notification so the server can distinguish pause from a network drop.
        client.sendEvent("bridge/paused", { paused: true });
        client.setPaused(true);
      }
      state = "paused";
      lastError = undefined;
      sessionId = null;
      stateDetail = {};
      await actions.detachAll();
      await updateBadge("paused");
      broadcastState();
      return { ok: true, status: publicStatus() };
    }
    // Resuming: clear pause, then reconnect only if the user had enabled the bridge.
    if (client) {
      client.setPaused(false);
    }
    state = "idle";
    await updateBadge("idle");
    broadcastState();
    if (config.enabled && config.token.trim().length > 0 && isLoopbackBridgeUrl(config.serverUrl)) {
      const status = await connectWith({ ...config, paused: false });
      return { ok: true, status };
    }
    return { ok: true, status: publicStatus() };
  }

  if (type === "bridge:setActiveTabOnly") {
    if (typeof message.activeTabOnly !== "boolean") {
      return { ok: false, error: "activeTabOnly must be a boolean" };
    }
    const activeTabOnly = message.activeTabOnly;
    const base = config ?? (await readConfig());
    config = { ...base, activeTabOnly };
    actions.setActiveTabOnly(activeTabOnly);
    await chrome.storage.local.set({ activeTabOnly });
    broadcastState();
    return { ok: true, status: publicStatus() };
  }

  return { ok: false, error: "unknown_message" };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void (async () => {
    try {
      const response = await handleMessage(message);
      sendResponse(response);
    } catch (error) {
      const text = error instanceof Error ? error.message : typeof error === "string" ? error : "bridge_error";
      sendResponse({ ok: false, error: redact(text) });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const stored = await chrome.storage.local.get([...STORAGE_KEYS]);
    const defaults: Record<string, unknown> = {};
    if (typeof stored.serverUrl !== "string") defaults.serverUrl = BRIDGE_DEFAULT_SERVER_URL;
    if (typeof stored.token !== "string") defaults.token = "";
    if (typeof stored.activeTabOnly !== "boolean") defaults.activeTabOnly = true;
    if (typeof stored.paused !== "boolean") defaults.paused = false;
    if (typeof stored.enabled !== "boolean") defaults.enabled = false;
    if (Object.keys(defaults).length > 0) await chrome.storage.local.set(defaults);
    await ensureInit();
  })();
});

chrome.runtime.onSuspend.addListener(() => {
  void actions.detachAll();
  if (client) client.disconnect();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (!client || client.currentState !== "connected" || tab.id === undefined) return;
  if (!changeInfo.url && changeInfo.status !== "complete") return;
  if (config?.activeTabOnly && !tab.active) return;
  const info: BrowserTabInfo = {
    id: String(tab.id),
    url: tab.url ?? tab.pendingUrl ?? "",
    title: tab.title ?? "",
    active: tab.active === true,
    ...(tab.status === "loading" ? { loading: true } : {}),
  };
  client.sendEvent("bridge/tab_updated", info);
});

void ensureInit().catch(() => {});
