import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileDiscovery } from "@noodlecup/domain";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Check } from "lucide-react";
import { api, wsUrl } from "../../../api.js";
import { readTerminalTheme } from "../../../lib/xtermTheme.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import type { LoginFlowResult } from "./LoginFlowPanel.js";

const TERMINAL_MIN_COLS = 2;
const TERMINAL_MAX_COLS = 500;
const TERMINAL_MIN_ROWS = 1;
const TERMINAL_MAX_ROWS = 200;

function clampDimension(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Embedded interactive PTY login panel for harnesses whose auth method declares
 * `interactivePty: true` (e.g. OpenCode's TUI `auth login`). Reuses the shared
 * xterm CSS-token theme and the existing `/ws` terminal protocol
 * (`terminal_subscribe`, `terminal_input`, `terminal_resize`, `terminal_exit`,
 * `terminal_close`).
 */
export function PtyLoginPanel({
  startLoginPty,
  onFinished,
}: {
  startLoginPty: () => Promise<{ profileId: string; termId: string }>;
  onFinished?: (result: LoginFlowResult) => void;
}) {
  const [termId, setTermId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [terminalError, setTerminalError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termIdRef = useRef<string | null>(null);
  const exitedRef = useRef(false);
  const finishedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const startLoginPtyRef = useRef(startLoginPty);
  startLoginPtyRef.current = startLoginPty;

  const sendFrame = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    const activeTermId = termIdRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !activeTermId) return;
    try {
      ws.send(JSON.stringify({ ...payload, termId: activeTermId }));
    } catch {
      /* dropped */
    }
  }, []);

  // Create and own the xterm.js instance once per mount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    document.body.appendChild(probe);

    const rootStyles = getComputedStyle(document.documentElement);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: rootStyles.getPropertyValue("--font-mono").trim() || "monospace",
      fontSize: 12,
      lineHeight: 1.2,
      scrollback: 2000,
      theme: readTerminalTheme(probe),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon((_event, uri) => {
      window.open(uri, "_blank", "noopener,noreferrer");
    }));
    term.open(container);
    termRef.current = term;
    fitAddonRef.current = fitAddon;

    const dataDisposable = term.onData((data) => {
      if (exitedRef.current) return;
      sendFrame({ type: "terminal_input", data });
    });

    const fit = () => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      try { fitAddon.fit(); } catch { return; }
      sendFrame({
        type: "terminal_resize",
        cols: clampDimension(term.cols, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, 80),
        rows: clampDimension(term.rows, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, 24),
      });
    };

    const resizeObserver = new ResizeObserver(() => fit());
    resizeObserver.observe(container);
    const raf = requestAnimationFrame(fit);

    const applyTheme = () => {
      term.options.theme = readTerminalTheme(probe);
    };
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
      probe.remove();
    };
  }, [sendFrame]);

  // Unmount cleanly closes the WebSocket.
  useEffect(
    () => () => {
      try {
        wsRef.current?.close();
      } catch {
        /* noop */
      }
      wsRef.current = null;
    },
    [],
  );

  const subscribe = useCallback((info: { profileId: string; termId: string }) => {
    try {
      wsRef.current?.close();
    } catch {
      /* noop */
    }
    termIdRef.current = info.termId;
    exitedRef.current = false;
    finishedRef.current = false;
    setTerminalError(null);

    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ type: "terminal_subscribe", termId: info.termId }));
        const term = termRef.current;
        if (term) {
          fitAddonRef.current?.fit();
          ws.send(JSON.stringify({
            type: "terminal_resize",
            termId: info.termId,
            cols: clampDimension(term.cols, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, 80),
            rows: clampDimension(term.rows, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, 24),
          }));
          term.focus();
        }
      } catch {
        /* dropped */
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          termId?: string;
          data?: string;
          code?: number | null;
          error?: string;
        };
        if (msg.termId !== undefined && msg.termId !== info.termId) return;
        if (msg.type === "terminal_output" && typeof msg.data === "string") {
          termRef.current?.write(msg.data);
        } else if (msg.type === "terminal_error") {
          exitedRef.current = true;
          setTerminalError(msg.error ?? "interactive sign-in terminal failed");
          setExitCode(-1);
        } else if (msg.type === "terminal_exit" && !finishedRef.current) {
          finishedRef.current = true;
          exitedRef.current = true;
          const code = typeof msg.code === "number" ? msg.code : -1;
          setExitCode(code);
          void (async () => {
            let discovery: ProfileDiscovery | null = null;
            let error: string | undefined;
            if (code === 0) {
              try {
                discovery = await api.discover(info.profileId);
              } catch (err: unknown) {
                error = err instanceof Error ? err.message : String(err);
                setDiscoverError(error);
              }
            }
            onFinishedRef.current?.({
              profileId: info.profileId,
              loginId: info.termId,
              exitCode: code,
              discovery,
              ...(error ? { error } : {}),
            });
          })();
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
    };
    ws.onerror = () => {
      try { ws.close(); } catch { /* noop */ }
    };
  }, []);

  const handleStart = useCallback(async () => {
    setStarting(true);
    setStartError(null);
    setTerminalError(null);
    setDiscoverError(null);
    setExitCode(null);
    exitedRef.current = false;
    finishedRef.current = false;
    termRef.current?.reset();
    try {
      const info = await startLoginPtyRef.current();
      setTermId(info.termId);
      subscribe(info);
    } catch (e: unknown) {
      setStartError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }, [subscribe]);

  // StrictMode-safe auto-start once per mount.
  useEffect(() => {
    if (autoStartedRef.current) return;
    autoStartedRef.current = true;
    void handleStart();
  }, [handleStart]);

  const handleCancel = useCallback(() => {
    const activeTermId = termIdRef.current;
    if (activeTermId && !exitedRef.current) {
      sendFrame({ type: "terminal_close" });
    }
    try {
      wsRef.current?.close();
    } catch {
      /* noop */
    }
    wsRef.current = null;
    termIdRef.current = null;
    exitedRef.current = true;
    setTermId(null);
    setExitCode(null);
  }, [sendFrame]);

  const isRunning = termId !== null && exitCode === null && !startError;

  return (
    <div className="space-y-2.5">
      <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
        Use arrow keys, Enter, or paste into the terminal below. Sign-in finishes automatically when the CLI exits.
      </p>

      <div
        ref={containerRef}
        aria-label="Interactive sign-in terminal"
        className="h-[280px] w-full overflow-hidden rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-1"
      />

      {startError ? <Alert variant="destructive">{startError}</Alert> : null}
      {terminalError ? <Alert variant="destructive">{terminalError}</Alert> : null}

      {exitCode === 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs text-[var(--success)]">
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sign-in completed — models and quota refreshed.</span>
          </div>
          {discoverError ? <Alert variant="destructive">Discover after sign-in failed: {discoverError}</Alert> : null}
        </div>
      ) : exitCode !== null ? (
        <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-2">
          <span>Interactive sign-in exited with code {exitCode}.</span>
          <Button variant="secondary" size="sm" disabled={starting} onClick={() => void handleStart()}>
            Retry
          </Button>
        </Alert>
      ) : (
        <div className="flex items-center justify-end gap-2">
          {isRunning ? (
            <Button variant="ghost" size="sm" onClick={handleCancel}>
              Cancel
            </Button>
          ) : (
            <Button variant="default" size="sm" disabled={starting} onClick={() => void handleStart()}>
              {starting ? "Starting…" : "Start sign-in"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
