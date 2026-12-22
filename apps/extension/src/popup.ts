/**
 * Popup UI controller: localhost server URL + pairing token form, connect /
 * disconnect, active-tab-only toggle and global pause kill-switch.
 */

import { BRIDGE_DEFAULT_SERVER_URL, isLoopbackBridgeUrl } from "./protocol.js";
import type { BridgeClientState, BridgeStateDetail } from "./bridge-client.js";

interface PopupStatus {
  state: BridgeClientState;
  detail?: BridgeStateDetail;
  lastError?: string;
  sessionId: string | null;
  paused: boolean;
  activeTabOnly: boolean;
  serverUrl: string;
  enabled: boolean;
}

interface MessageResponse {
  ok: boolean;
  status?: PopupStatus;
  error?: string;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing popup element: ${id}`);
  return element as T;
}

const statusDot = byId<HTMLSpanElement>("statusDot");
const statusText = byId<HTMLElement>("statusText");
const statusDetail = byId<HTMLParagraphElement>("statusDetail");
const serverUrlInput = byId<HTMLInputElement>("serverUrl");
const tokenInput = byId<HTMLInputElement>("token");
const connectForm = byId<HTMLFormElement>("connectForm");
const connectButton = byId<HTMLButtonElement>("connectButton");
const disconnectButton = byId<HTMLButtonElement>("disconnectButton");
const activeTabOnlyInput = byId<HTMLInputElement>("activeTabOnly");
const pauseButton = byId<HTMLButtonElement>("pauseButton");
const errorText = byId<HTMLParagraphElement>("errorText");

let currentStatus: PopupStatus = {
  state: "idle",
  sessionId: null,
  paused: false,
  activeTabOnly: true,
  serverUrl: BRIDGE_DEFAULT_SERVER_URL,
  enabled: false,
};

function statusLabel(state: BridgeClientState): string {
  switch (state) {
    case "idle":
      return "Disconnected";
    case "connecting":
      return "Connecting";
    case "handshaking":
      return "Pairing";
    case "connected":
      return "Connected";
    case "reconnecting":
      return "Reconnecting";
    case "auth_rejected":
      return "Pairing rejected";
    case "paused":
      return "Paused";
  }
}

function statusDetailText(status: PopupStatus): string {
  const error = status.lastError ?? status.detail?.lastError;
  if (error) return error;
  switch (status.state) {
    case "connected":
      return status.sessionId
        ? `Session ${status.sessionId.slice(0, 16)} · ${status.activeTabOnly ? "active tab only" : "all tabs allowed"}`
        : "Extension bridge connected";
    case "connecting":
      return "Opening loopback WebSocket…";
    case "handshaking":
      return "Sending bridge/hello pairing handshake…";
    case "reconnecting": {
      const attempts = status.detail?.attempts;
      const nextRetry = status.detail?.nextRetryMs;
      const parts: string[] = [];
      if (typeof attempts === "number") parts.push(`attempt ${attempts}`);
      if (typeof nextRetry === "number") parts.push(`retry in ${Math.max(1, Math.round(nextRetry / 1000))}s`);
      return parts.length > 0 ? `Waiting to reconnect (${parts.join(", ")})` : "Waiting to reconnect";
    }
    case "auth_rejected":
      return "The pairing token was rejected. Enter a valid token and connect again.";
    case "paused":
      return "Kill-switch active. The socket is closed and debugging is detached.";
    case "idle":
      return status.enabled
        ? "Enter the pairing token to connect."
        : "Enter the server URL and pairing token to connect.";
  }
}

function showError(message?: string): void {
  if (message && message.length > 0) {
    errorText.textContent = message;
    errorText.hidden = false;
  } else {
    errorText.textContent = "";
    errorText.hidden = true;
  }
}

function render(status: PopupStatus): void {
  currentStatus = status;
  statusDot.dataset.state = status.state;
  statusText.textContent = statusLabel(status.state);
  statusDetail.textContent = statusDetailText(status);
  if (document.activeElement !== serverUrlInput || serverUrlInput.value.length === 0) {
    serverUrlInput.value = status.serverUrl || BRIDGE_DEFAULT_SERVER_URL;
  }
  activeTabOnlyInput.checked = status.activeTabOnly;
  pauseButton.textContent = status.paused ? "Resume bridge" : "Pause bridge";
  const busy =
    status.paused ||
    status.state === "connecting" ||
    status.state === "handshaking" ||
    status.state === "connected";
  connectButton.disabled = busy;
  disconnectButton.disabled = status.paused || (status.state === "idle" && !status.enabled);
  if (status.lastError) showError(status.lastError);
}

async function send(message: unknown): Promise<MessageResponse> {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (typeof response === "object" && response !== null) return response as MessageResponse;
    return { ok: false, error: "Unexpected response from background worker" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Extension messaging failed" };
  }
}

connectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const serverUrl = serverUrlInput.value.trim();
  const token = tokenInput.value;
  if (!isLoopbackBridgeUrl(serverUrl)) {
    showError("Server URL must be a loopback ws:// or wss:// URL (127.0.0.1 or localhost).");
    return;
  }
  if (token.trim().length === 0) {
    showError("Pairing token is required.");
    return;
  }
  showError();
  connectButton.disabled = true;
  void send({ type: "bridge:connect", serverUrl, token }).then((response) => {
    if (response.ok && response.status) {
      render(response.status);
      showError();
    } else {
      showError(response.error ?? "Failed to connect");
      connectButton.disabled = false;
    }
  });
});

disconnectButton.addEventListener("click", () => {
  showError();
  void send({ type: "bridge:disconnect" }).then((response) => {
    if (response.ok && response.status) render(response.status);
    else showError(response.error ?? "Failed to disconnect");
  });
});

activeTabOnlyInput.addEventListener("change", () => {
  const activeTabOnly = activeTabOnlyInput.checked;
  void send({ type: "bridge:setActiveTabOnly", activeTabOnly }).then((response) => {
    if (response.ok && response.status) {
      render(response.status);
    } else {
      activeTabOnlyInput.checked = !activeTabOnly;
      showError(response.error ?? "Failed to update tab permission");
    }
  });
});

pauseButton.addEventListener("click", () => {
  const nextPaused = !currentStatus.paused;
  showError();
  void send({ type: "bridge:pause", paused: nextPaused }).then((response) => {
    if (response.ok && response.status) render(response.status);
    else showError(response.error ?? "Failed to update pause state");
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (typeof message !== "object" || message === null) return;
  const typed = message as { type?: unknown; status?: PopupStatus };
  if (typed.type === "bridge:state" && typed.status) {
    render(typed.status);
  }
});

async function init(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(["serverUrl", "token", "activeTabOnly"]);
    serverUrlInput.value =
      typeof stored.serverUrl === "string" && stored.serverUrl.length > 0
        ? stored.serverUrl
        : BRIDGE_DEFAULT_SERVER_URL;
    tokenInput.value = typeof stored.token === "string" ? stored.token : "";
    activeTabOnlyInput.checked = stored.activeTabOnly !== false;
  } catch {
    serverUrlInput.value = BRIDGE_DEFAULT_SERVER_URL;
  }
  const response = await send({ type: "bridge:getState" });
  if (response.ok && response.status) render(response.status);
}

void init();
