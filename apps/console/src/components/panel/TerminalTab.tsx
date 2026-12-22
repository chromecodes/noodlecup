import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Power, RotateCw, Square } from "lucide-react";
import { wsUrl } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { newTabId } from "../../lib/rightPanelPrefs.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";

/** Display-side scrollback cap (chars); the server caps its own ring at 128 KB. */
const DISPLAY_CAP = 128 * 1024;

function capBuffer(text: string): string {
  return text.length > DISPLAY_CAP ? text.slice(text.length - DISPLAY_CAP) : text;
}

/**
 * Real interactive shell over the existing `/ws` endpoint (blueprint §4.2):
 * `terminal_open` on mount, `terminal_input` per Enter, `terminal_close` on
 * unmount or Restart. Output streams in as `terminal_output`; the shell's end
 * surfaces via `terminal_exit`. Quick actions: Ctrl+C, Clear, Restart.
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
  const [output, setOutput] = useState("");
  const [exited, setExited] = useState(false);
  const [connected, setConnected] = useState(false);
  const [input, setInput] = useState("");
  const wsRef = useRef<WebSocket | null>(null);
  const termIdRef = useRef(newTabId());
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  /** Bumped by Restart/initial mount to re-run the connection effect. */
  const [generation, setGeneration] = useState(0);

  // Connect (or reconnect on Restart) whenever the generation changes.
  useEffect(() => {
    const termId = termIdRef.current;
    let closed = false;
    setOutput("");
    setExited(false);
    setConnected(false);

    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      ws.send(JSON.stringify({ type: "terminal_open", termId, ...(projectId ? { projectId } : {}), ...(threadId ? { threadId } : {}) }));
    };
    ws.onmessage = (ev) => {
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
          setOutput((cur) => capBuffer(cur + msg.data));
        } else if (msg.type === "terminal_exit") {
          setExited(true);
        } else if (msg.type === "terminal_error") {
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
      try {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "terminal_close", termId }));
        ws.close();
      } catch { /* noop */ }
      wsRef.current = null;
    };
    // termIdRef.current is stable per mount; `generation` drives restarts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generation]);

  // Pin to the bottom while new output arrives — unless the user scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [output]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const sendInput = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === ws.OPEN && !exited) {
      ws.send(JSON.stringify({ type: "terminal_input", termId: termIdRef.current, data }));
    }
  }, [exited]);

  const restart = () => {
    const ws = wsRef.current;
    try {
      if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "terminal_close", termId: termIdRef.current }));
    } catch { /* noop */ }
    termIdRef.current = newTabId();
    stickRef.current = true;
    setGeneration((g) => g + 1);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--surface-recessed)]">
      {/* Quick actions */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1">
        <span
          className={cn(
            "h-1.5 w-1.5 rounded-full",
            exited ? "bg-[var(--destructive)]" : connected ? "bg-[var(--success)]" : "bg-[var(--warning)]",
          )}
          title={exited ? "Shell exited" : connected ? "Shell connected" : "Connecting…"}
          aria-label={exited ? "Shell exited" : connected ? "Shell connected" : "Connecting"}
        />
        <span className="text-[10px] text-[var(--subtle-foreground)]">
          {exited ? "exited" : connected ? "running" : "connecting…"}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" title="Send Ctrl+C" aria-label="Send Ctrl+C" onClick={() => sendInput("\x03")}>
            <Square className="h-3 w-3" />
          </Button>
          <Button variant="ghost" size="icon-sm" title="Clear scrollback" aria-label="Clear scrollback" onClick={() => setOutput("")}>
            <Eraser className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon-sm" title="Restart shell" aria-label="Restart shell" onClick={restart}>
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
        </span>
      </div>

      {/* Scrollback */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2 font-mono text-[11px] leading-[1.45] text-[var(--readback-foreground)]"
      >
        <pre className="whitespace-pre-wrap break-all">{output}</pre>
        {exited ? (
          <div className="mt-1 flex items-center gap-2 text-[var(--subtle-foreground)]">
            <Power className="h-3 w-3" />
            <span>Shell exited.</span>
            <button type="button" className="cursor-pointer text-[var(--primary)] underline" onClick={restart}>
              Restart
            </button>
          </div>
        ) : null}
      </div>

      {/* Input line */}
      <form
        className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-hairline)] px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.length === 0) return;
          sendInput(`${input}\n`);
          setInput("");
        }}
      >
        <span className="shrink-0 font-mono text-[11px] text-[var(--subtle-foreground)]" aria-hidden="true">❯</span>
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={exited ? "Shell exited — Restart to continue" : "Type a command…"}
          disabled={exited}
          aria-label="Terminal input"
          className="h-6 flex-1 border-0 bg-transparent px-1 font-mono text-[11px] focus:border-0"
        />
      </form>
    </div>
  );
}
