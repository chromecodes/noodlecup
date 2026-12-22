/**
 * Server-side hub for the optional Noodlecup MV3 browser extension bridge.
 *
 * Manages in-memory one-time pairing tokens (CSPRNG, 5-minute TTL, single-use,
 * revocable), authenticates loopback WebSocket connections via the shared
 * `bridge/hello` handshake, wraps each accepted socket as a `BridgeTransport`,
 * and exposes the active `ExtensionBridgeDriver` to `BrowserService`.
 *
 * Security invariants:
 * - Tokens are generated from `crypto.randomBytes(24)` base64url and only their
 *   SHA-256 digest is retained in memory; plaintext tokens are never logged or
 *   returned by status queries.
 * - Non-loopback `remoteAddress` values are rejected unless explicitly allowed.
 * - Invalid/missing tokens close the socket with application code `4001`.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  ExtensionBridgeDriver,
  createRpcError,
  createRpcResponse,
  isJsonRpcRequest,
  validateBridgeHello,
  type BridgeTransport,
  type BrowserPolicy,
  type JsonRpcId,
  type JsonRpcMessage,
} from "@noodlecup/browser";
import type { BrowserExtensionStatus } from "@noodlecup/domain";

export const EXTENSION_PAIRING_TTL_SEC = 300;
export const EXTENSION_AUTH_CLOSE_CODE = BRIDGE_ERROR_CODES.unauthorized;

/** Minimal socket surface the hub needs; adapts `ws` WebSocket in app.ts. */
export interface HubSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onMessage(handler: (data: string) => void): () => void;
  onClose(handler: (reason?: string) => void): () => void;
}

export interface ExtensionBridgeHubOptions {
  /** Explicit opt-in for non-loopback connections (default false). */
  allowNonLoopback?: boolean;
  /** Current policy snapshot used to construct the extension driver. */
  getPolicy?: () => BrowserPolicy;
  /** Called when the active driver appears/changes/disappears. */
  onDriverChange?: (driver: ExtensionBridgeDriver | null) => void;
  /** Clock injection for tests. */
  now?: () => number;
  /** Generate session ids (tests can make them deterministic). */
  createSessionId?: () => string;
  /** Disable the best-effort `browser/tabs` refresh after handshake (tests). */
  refreshTabCountOnConnect?: boolean;
}

export type ExtensionBridgeHubStatus = Omit<BrowserExtensionStatus, "driverSource">;

interface ActiveConnection {
  driver: ExtensionBridgeDriver;
  socket: HubSocket;
  transport: BridgeTransport;
  sessionId: string;
  extensionVersion: string;
  connectedAt: number;
  paused: boolean;
  activeTabCount: number;
  cleanup: () => void;
}

function digestToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** True for IPv4 loopback (127.0.0.0/8), ::1 and IPv4-mapped ::ffff:127.x.x.x. */
export function isLoopbackRemoteAddress(raw: string | undefined | null): boolean {
  if (typeof raw !== "string") return false;
  let addr = raw.trim().toLowerCase();
  if (addr.startsWith("::ffff:")) addr = addr.slice("::ffff:".length);
  if (addr === "::1") return true;
  return /^127(?:\.\d{1,3}){3}$/.test(addr) || addr === "127.0.0.1";
}

export class ExtensionBridgeHub {
  private readonly now: () => number;
  private readonly allowNonLoopback: boolean;
  private readonly getPolicy: (() => BrowserPolicy) | undefined;
  private readonly createSessionId: () => string;
  private readonly refreshTabCountOnConnect: boolean;
  private readonly driverListeners = new Set<(driver: ExtensionBridgeDriver | null) => void>();
  private readonly statusListeners = new Set<(status: ExtensionBridgeHubStatus) => void>();
  private pendingToken: { digest: Buffer; expiresAt: number } | null = null;
  private active: ActiveConnection | null = null;

  constructor(options: ExtensionBridgeHubOptions = {}) {
    this.now = options.now ?? Date.now;
    this.allowNonLoopback = options.allowNonLoopback === true;
    this.getPolicy = options.getPolicy;
    this.createSessionId = options.createSessionId ?? (() => randomUUID());
    this.refreshTabCountOnConnect = options.refreshTabCountOnConnect !== false;
    if (options.onDriverChange) this.driverListeners.add(options.onDriverChange);
  }

  // ---- Pairing tokens (in-memory, CSPRNG, single-use, revocable) ----

  /** Issue a fresh one-time pairing token (replaces any previous pending token). */
  createPairingToken(): string {
    const token = randomBytes(24).toString("base64url");
    this.pendingToken = {
      digest: digestToken(token),
      expiresAt: this.now() + EXTENSION_PAIRING_TTL_SEC * 1000,
    };
    this.emitStatus();
    return token;
  }

  /** Drop any pending pairing token without touching an active connection. */
  revokePairingToken(): void {
    if (!this.pendingToken) return;
    this.pendingToken = null;
    this.emitStatus();
  }

  hasPendingToken(): boolean {
    if (!this.pendingToken) return false;
    if (this.now() >= this.pendingToken.expiresAt) {
      this.pendingToken = null;
      return false;
    }
    return true;
  }

  /** Constant-time verify + consume (single-use). Expired tokens are rejected. */
  verifyAndConsume(token: string): boolean {
    const pending = this.pendingToken;
    if (!pending) return false;
    if (this.now() >= pending.expiresAt) {
      this.pendingToken = null;
      return false;
    }
    if (typeof token !== "string" || token.length === 0) return false;
    const candidate = digestToken(token);
    const match = candidate.length === pending.digest.length && timingSafeEqual(candidate, pending.digest);
    if (!match) return false;
    this.pendingToken = null;
    return true;
  }

  // ---- Observer hooks ----

  onDriverChange(listener: (driver: ExtensionBridgeDriver | null) => void): () => void {
    this.driverListeners.add(listener);
    return () => this.driverListeners.delete(listener);
  }

  onStatusChange(listener: (status: ExtensionBridgeHubStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  getDriver(): ExtensionBridgeDriver | null {
    return this.active?.driver ?? null;
  }

  getStatus(): ExtensionBridgeHubStatus {
    const active = this.active;
    return {
      connected: active !== null,
      paused: active?.paused ?? false,
      extensionVersion: active?.extensionVersion ?? null,
      connectedAt: active?.connectedAt ?? null,
      activeTabCount: active?.activeTabCount ?? 0,
      hasPendingToken: this.hasPendingToken(),
    };
  }

  private emitStatus(): void {
    const status = this.getStatus();
    for (const listener of [...this.statusListeners]) {
      try {
        listener(status);
      } catch {
        /* observer errors must not break hub state */
      }
    }
  }

  private setActive(next: ActiveConnection | null): void {
    const prev = this.active;
    this.active = next;
    if (prev === next) return;
    if (prev) {
      try {
        prev.cleanup();
      } catch {
        /* best-effort cleanup */
      }
      void prev.driver.close().catch(() => {});
    }
    const driver = next?.driver ?? null;
    for (const listener of [...this.driverListeners]) {
      try {
        listener(driver);
      } catch {
        /* observer errors must not break connection handoff */
      }
    }
    this.emitStatus();
  }

  // ---- WebSocket attach + handshake ----

  /**
   * Attach a newly accepted `/ws/browser-bridge` socket. Enforces loopback,
   * waits for a validated `bridge/hello` with a valid one-time token, then
   * hands the socket to an `ExtensionBridgeDriver`. Rejects everything else
   * with the protocol's auth close code (4001).
   */
  attachSocket(socket: HubSocket, meta: { remoteAddress?: string | null } = {}): void {
    if (!this.allowNonLoopback && !isLoopbackRemoteAddress(meta.remoteAddress)) {
      this.closeQuietly(socket, 1008, "loopback_only");
      return;
    }

    let authenticated = false;
    let closed = false;
    const messageHandlers = new Set<(message: unknown) => void>();
    const disconnectHandlers = new Set<(reason?: unknown) => void>();

    const unsubMessage = socket.onMessage((raw) => {
      if (closed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        if (!authenticated) {
          this.closeQuietly(socket, EXTENSION_AUTH_CLOSE_CODE, "invalid_hello");
          teardownTransportListeners();
        }
        return;
      }
      if (!authenticated) {
        handleHello(parsed);
        return;
      }
      for (const handler of [...messageHandlers]) {
        try {
          handler(parsed);
        } catch {
          /* driver listener errors must not break socket dispatch */
        }
      }
    });
    const unsubClose = socket.onClose((reason) => {
      if (closed) return;
      closed = true;
      const handlers = [...disconnectHandlers];
      disconnectHandlers.clear();
      for (const handler of handlers) {
        try {
          handler(reason ?? "socket_closed");
        } catch {
          /* ignore */
        }
      }
      if (!authenticated) {
        teardownTransportListeners();
      }
    });

    const teardownTransportListeners = () => {
      try {
        unsubMessage();
      } catch {
        /* ignore */
      }
      try {
        unsubClose();
      } catch {
        /* ignore */
      }
    };

    const failAuth = (id: JsonRpcId | null, reason: string) => {
      if (authenticated || closed) return;
      closed = true;
      teardownTransportListeners();
      if (id !== null) {
        try {
          socket.send(
            JSON.stringify(createRpcError(id, BRIDGE_ERROR_CODES.unauthorized, "invalid pairing token")),
          );
        } catch {
          /* socket may already be closing */
        }
      }
      this.closeQuietly(socket, EXTENSION_AUTH_CLOSE_CODE, reason);
    };

    const transport: BridgeTransport = {
      send: (message: JsonRpcMessage) => {
        if (closed) throw new Error("Extension bridge socket is closed");
        socket.send(JSON.stringify(message));
      },
      onMessage: (handler) => {
        messageHandlers.add(handler);
        return () => messageHandlers.delete(handler);
      },
      onDisconnect: (handler) => {
        disconnectHandlers.add(handler);
        return () => disconnectHandlers.delete(handler);
      },
      close: () => {
        if (closed) return;
        this.closeQuietly(socket, 1000, "bridge_closed");
      },
    };

    const handleHello = (parsed: unknown) => {
      if (!isJsonRpcRequest(parsed) || parsed.method !== BRIDGE_HELLO_METHOD) {
        closed = true;
        teardownTransportListeners();
        this.closeQuietly(socket, 1008, "expected_hello");
        return;
      }
      const validation = validateBridgeHello(parsed.params);
      if (!validation.ok) {
        if (/token/i.test(validation.reason)) {
          failAuth(parsed.id, "invalid_token");
        } else {
          closed = true;
          teardownTransportListeners();
          try {
            socket.send(
              JSON.stringify(
                createRpcError(parsed.id, BRIDGE_ERROR_CODES.invalidRequest, validation.reason),
              ),
            );
          } catch {
            /* best-effort */
          }
          this.closeQuietly(socket, 1008, "invalid_hello");
        }
        return;
      }
      const hello = validation.hello;
      if (!this.verifyAndConsume(hello.token)) {
        failAuth(parsed.id, "invalid_token");
        return;
      }

      authenticated = true;
      // Replace any previous session cleanly before the new handshake reply.
      if (this.active) this.setActive(null);

      const sessionId = this.createSessionId();
      const entry: ActiveConnection = {
        driver: undefined as unknown as ExtensionBridgeDriver,
        socket,
        transport,
        sessionId,
        extensionVersion: hello.extensionVersion,
        connectedAt: this.now(),
        paused: false,
        activeTabCount: 0,
        cleanup: () => {
          closed = true;
          teardownTransportListeners();
          messageHandlers.clear();
          disconnectHandlers.clear();
          // Close the extension socket too: disconnect/replace must never
          // leave it dangling (transport.close() is a no-op once `closed`).
          this.closeQuietly(socket, 1000, "bridge_closed");
        },
      };
      const driver = new ExtensionBridgeDriver(transport, {
        policy: this.getPolicy?.() ?? {},
        sessionId,
        onPausedChange: (paused) => {
          if (this.active !== entry) return;
          entry.paused = paused;
          this.emitStatus();
        },
        onDisconnect: (reason) => {
          if (this.active !== entry) return;
          // Socket closed underneath the driver: clear active + notify.
          this.setActive(null);
          void reason;
        },
      });
      entry.driver = driver;

      try {
        socket.send(
          JSON.stringify(createRpcResponse(parsed.id, { accepted: true, sessionId })),
        );
      } catch {
        entry.cleanup();
        closed = true;
        void driver.close().catch(() => {});
        return;
      }

      // Notify driver listeners/status after the hello response is queued.
      this.setActive(entry);
      if (this.refreshTabCountOnConnect) {
        void this.refreshTabCount(sessionId);
      }
    };
  }

  private async refreshTabCount(sessionId: string): Promise<void> {
    const active = this.active;
    if (!active || active.sessionId !== sessionId) return;
    try {
      const tabs = await active.driver.tabs();
      if (this.active !== active) return;
      active.activeTabCount = Array.isArray(tabs) ? tabs.length : 0;
      this.emitStatus();
    } catch {
      /* best-effort: extension may not expose tabs yet */
    }
  }

  private closeQuietly(socket: HubSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      /* socket may already be closed */
    }
  }

  // ---- Lifecycle ----

  /** Revoke pending pairing token and disconnect any active extension cleanly. */
  async disconnect(): Promise<void> {
    this.revokePairingToken();
    this.setActive(null);
  }

  async close(): Promise<void> {
    this.pendingToken = null;
    this.setActive(null);
    this.driverListeners.clear();
    this.statusListeners.clear();
  }
}
