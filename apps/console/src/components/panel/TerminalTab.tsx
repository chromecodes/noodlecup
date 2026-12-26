import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Eraser, RotateCw } from "lucide-react";
import { api, wsUrl } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { newTabId } from "../../lib/rightPanelPrefs.js";
import { Button } from "../ui/button.js";
import { ProcessPill } from "../ProcessPill.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const BACKEND_OPTIONS = [
  { value: "pty", label: "PTY" },
  { value: "tmux", label: "tmux" },
] as const;

const TERMINAL_MIN_COLS = 2;
const TERMINAL_MAX_COLS = 500;
const TERMINAL_MIN_ROWS = 1;
const TERMINAL_MAX_ROWS = 200;

/** Resolve a CSS theme variable to a concrete color usable by xterm's canvas. */
function resolveColor(styles: CSSStyleDeclaration, probe: HTMLElement, name: string): string {
  const raw = styles.getPropertyValue(name).trim();
  if (!raw) return "";
  probe.style.color = `var(${name})`;
  const resolved = getComputedStyle(probe).color;
  probe.style.color = "";
  return resolved || raw;
}

/** Build the xterm theme entirely from Noodlecup CSS tokens (no hex literals). */
function readTerminalTheme(probe: HTMLElement): ITheme {
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) => resolveColor(styles, probe, name);
  const background = color("--surface-recessed");
  const foreground = color("--readback-foreground");
  const primary = color("--primary");
  const destructive = color("--destructive");
  const success = color("--success");
  const warning = color("--warning");
  const muted = color("--muted-foreground");
  const selection = color("--surface-selected") || muted;
  return {
    background,
    foreground,
    cursor: primary,
    cursorAccent: background,
    selectionBackground: selection,
    selectionForeground: foreground,
    black: muted,
    brightBlack: muted,
    red: destructive,
    brightRed: destructive,
    green: success,
    brightGreen: success,
    yellow: warning,
    brightYellow: warning,
    blue: primary,
    brightBlue: primary,
    magenta: primary,
    brightMagenta: primary,
    cyan: success,
    brightCyan: success,
    white: foreground,
    brightWhite: foreground,
  };
}

function clampDimension(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Full-bleed interactive xterm.js terminal over the existing `/ws` endpoint
 * (blueprint §2–§3): `terminal_open` on mount, raw `terminal_input` from
 * xterm keystrokes, `terminal_resize` from FitAddon/ResizeObserver,
 * `terminal_close` on unmount or Restart. Output streams in as
 * `terminal_output` with ANSI escape codes intact; `terminal_exit` and
 * `terminal_error` update the status header.
 */
export function TerminalTab({
  projectId,
  threadId,
  onError,
}: {
  projectId: string | null;
  threadId?: string | null;
  onError?: (message: string) => void;
}) {
  const [exited, setExited] = useState(false);
  const [connected, setConnected] = useState(false);
  const [generation, setGeneration] = useState(0);
  // Phase T9 D7: PTY (portable default) vs tmux (persistent, isolated socket).
  const [backend, setBackend] = useState<"pty" | "tmux">("pty");
  /** null = the server does not report tmux availability yet (honest unknown). */
  const [tmuxAvailable, setTmuxAvailable] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termIdRef = useRef<string>(newTabId());
  const exitedRef = useRef(false);
  const openedRef = useRef(false);
  const backendRef = useRef(backend);
  backendRef.current = backend;

  // One-shot tmux availability probe (GET /api/processes → summary.tmuxAvailable).
  useEffect(() => {
    let cancelled = false;
    void api
      .listProcesses()
      .then((res) => {
        if (cancelled) return;
        setTmuxAvailable(res.ok ? res.data?.summary?.tmuxAvailable ?? false : false);
      })
      .catch(() => {
        if (!cancelled) setTmuxAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Create and own the xterm.js instance once per mount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Hidden probe used to turn CSS variables / color-mix() into concrete colors.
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
      scrollback: 5000,
      theme: readTerminalTheme(probe),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon((_event, uri) => {
      window.open(uri, "_blank", "noopener,noreferrer");
    }));
    term.open(container);
    termRef.current = term;

    const sendFrame = (payload: Record<string, unknown>) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || !openedRef.current) return;
      try {
        ws.send(JSON.stringify({ ...payload, termId: termIdRef.current }));
      } catch { /* dropped */ }
    };

    // Raw keystrokes (Ctrl+C, arrows, Tab, paste) flow straight to the PTY.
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
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      probe.remove();
    };
  }, []);

  // Connect (or reconnect on Restart) whenever the generation changes.
  useEffect(() => {
    const termId = termIdRef.current;
    let closed = false;
    setExited(false);
    setConnected(false);
    exitedRef.current = false;
    openedRef.current = false;

    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      if (closed) return;
      setConnected(true);
      const term = termRef.current;
      ws.send(JSON.stringify({
        type: "terminal_open",
        termId,
        cols: clampDimension(term?.cols ?? 80, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, 80),
        rows: clampDimension(term?.rows ?? 24, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, 24),
        // Phase T9 D7: persistence backend (older servers ignore the field).
        backend: backendRef.current,
        ...(projectId ? { projectId } : {}),
        ...(threadId ? { threadId } : {}),
      }));
      openedRef.current = true;
    };
    ws.onmessage = (ev) => {
      if (closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          termId?: string;
          data?: string;
          code?: number | null;
          error?: string;
        };
        if (msg.termId !== undefined && msg.termId !== termId) return;
        if (msg.type === "terminal_output" && typeof msg.data === "string") {
          termRef.current?.write(msg.data);
        } else if (msg.type === "terminal_exit") {
          exitedRef.current = true;
          setExited(true);
        } else if (msg.type === "terminal_error") {
          exitedRef.current = true;
          setExited(true);
          onError?.(msg.error ?? "terminal failed to open");
        }
      } catch { /* ignore malformed frame */ }
    };
    ws.onclose = () => {
      if (!closed) setConnected(false);
    };
    ws.onerror = () => {
      try { ws.close(); } catch { /* noop */ }
    };

    return () => {
      closed = true;
      openedRef.current = false;
      try {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "terminal_close", termId }));
        ws.close();
      } catch { /* noop */ }
      if (wsRef.current === ws) wsRef.current = null;
    };
    // termIdRef.current is stable per mount; `generation` drives restarts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generation]);

  const restart = useCallback(() => {
    const termId = termIdRef.current;
    const ws = wsRef.current;
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "terminal_close", termId }));
      }
    } catch { /* noop */ }
    termIdRef.current = newTabId();
    openedRef.current = false;
    exitedRef.current = false;
    termRef.current?.reset();
    setExited(false);
    setGeneration((g) => g + 1);
  }, []);

  /** Phase T9 D7: switch PTY ↔ tmux and relaunch on the new backend. */
  const switchBackend = useCallback(
    (next: "pty" | "tmux") => {
      if (next === backendRef.current) return;
      if (next === "tmux" && tmuxAvailable === false) return; // honest: no tmux here
      setBackend(next);
      backendRef.current = next;
      restart();
    },
    [restart, tmuxAvailable],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--surface-recessed)]">
      {/* Minimal header: status, shell label, Clear, Restart */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1">
        <span
          className={cn(
            "h-1.5 w-1.5 rounded-full",
            exited ? "bg-[var(--destructive)]" : connected ? "bg-[var(--success)]" : "bg-[var(--warning)]",
          )}
          title={exited ? "Shell exited" : connected ? "Shell connected" : "Connecting…"}
          aria-label={exited ? "Shell exited" : connected ? "Shell connected" : "Connecting"}
        />
        <span className="text-[10px] font-medium text-[var(--subtle-foreground)]">Shell</span>
        <span className="text-[10px] text-[var(--subtle-foreground)]">
          {exited ? "exited" : connected ? "running" : "connecting…"}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {/* Phase T9 D7: backend selector — tmux disabled with an honest hint */}
          <Select
            value={backend}
            onValueChange={(v) => switchBackend(v === "tmux" ? "tmux" : "pty")}
            items={toSelectItems(BACKEND_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
          >
            <SelectTrigger
              aria-label="Terminal backend"
              title={
                tmuxAvailable === false
                  ? "tmux not installed — the portable PTY backend is used (honest fallback)"
                  : tmuxAvailable === null
                    ? "tmux availability not reported by this server yet"
                    : "PTY (portable) or tmux (persistent session on an isolated socket)"
              }
              className="h-6 w-[74px] px-1.5 text-[10px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BACKEND_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value} disabled={o.value === "tmux" && tmuxAvailable !== true}>
                  {o.value === "tmux" && tmuxAvailable !== true ? "tmux (not installed)" : o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ProcessPill />
          <Button
            variant="ghost"
            size="icon-sm"
            title="Clear terminal"
            aria-label="Clear terminal"
            onClick={() => termRef.current?.clear()}
          >
            <Eraser className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon-sm" title="Restart shell" aria-label="Restart shell" onClick={restart}>
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
        </span>
      </div>

      {/* Full-bleed interactive xterm canvas */}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
