import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChefHat,
  ExternalLink,
  Globe,
  Keyboard,
  Maximize2,
  MousePointerClick,
  Pause,
  Play,
  Plug,
  RefreshCw,
  Shield,
  X,
} from "lucide-react";
import type { BrowserExtensionStatus, BrowserPolicy, BrowserSessionState, BrowserTabInfo } from "@noodlecup/domain";
import { api, wsUrl, type BrowserWsMessage } from "../../api.js";
import { mapClientPointToViewport, playwrightKey } from "../../lib/browserPointer.js";
import { normalizePreviewUrl } from "../../lib/browserUrl.js";
import { cn } from "../../lib/cn.js";
import { Button } from "../ui/button.js";
import { Input, Textarea } from "../ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import { CopyButton } from "../CopyButton.js";
import { BrowserRecipesPanel, ScreenshotLightbox } from "../browser/index.js";

/**
 * Right-panel browser tab (browser-agent blueprint §4 + Phase 4): a mode
 * switcher between the **Live Agent Browser** (real interactive screencast of
 * the isolated agent Chromium over `/ws` — scaled coordinate clicks, wheel,
 * keyboard capture on focus, URL bar, tab strip, fullscreen screenshot,
 * saved-recipes drawer, MV3 extension pairing + driver switch, Pause / Take
 * Over, and a domain allow/deny policy popover) and **Simple Preview** (the
 * original sandboxed iframe for local dev servers). Live is always the
 * default mode. Only OKLCH `var(--…)` theme tokens are used — zero hardcoded
 * colors.
 */

/** Shared live-session key; the server also accepts project ids here. */
const BROWSER_SESSION = "default";
const MODE_STORAGE_KEY = "noodlecup:browser-tab-mode";

type ViewMode = "live" | "preview";

function loadMode(): ViewMode {
  try {
    // Live Agent Browser is the default — the iframe preview is opt-in only.
    return localStorage.getItem(MODE_STORAGE_KEY) === "preview" ? "preview" : "live";
  } catch {
    return "live";
  }
}

function saveMode(mode: ViewMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    /* storage unavailable: mode simply does not persist */
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function BrowserTab({
  initialUrl,
  onUrlChange,
  projectId,
  onInsertComposerText,
}: {
  initialUrl?: string;
  /** Remember the last navigated URL on the tab (persisted prefs). */
  onUrlChange?: (url: string) => void;
  /** Project scope for the saved-recipes drawer. */
  projectId?: string | null;
  /** "Run in chat" from the recipes drawer inserts into the composer. */
  onInsertComposerText?: (text: string) => void;
}) {
  const [mode, setMode] = useState<ViewMode>(loadMode);

  const switchMode = (next: ViewMode) => {
    setMode(next);
    saveMode(next);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Mode switcher */}
      <div className="flex shrink-0 items-center gap-0.5 border-b border-[var(--border-hairline)] px-2 py-1">
        <ModeButton
          active={mode === "live"}
          onClick={() => switchMode("live")}
          icon={<Globe className="h-3 w-3" />}
          label="Live Agent Browser"
        />
        <ModeButton
          active={mode === "preview"}
          onClick={() => switchMode("preview")}
          icon={<ExternalLink className="h-3 w-3" />}
          label="Simple Preview"
        />
      </div>
      {mode === "live" ? (
        <LiveAgentBrowser initialUrl={initialUrl} onUrlChange={onUrlChange} projectId={projectId} onInsertComposerText={onInsertComposerText} />
      ) : (
        <SimplePreviewBrowser initialUrl={initialUrl} onUrlChange={onUrlChange} />
      )}
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] transition",
        active
          ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
          : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Live Agent Browser
// ---------------------------------------------------------------------------

interface ScreencastFrame {
  data: string;
  /** Source viewport pixels from the server frame message (when decodable). */
  width: number | null;
  height: number | null;
}

function LiveAgentBrowser({
  initialUrl,
  onUrlChange,
  projectId,
  onInsertComposerText,
}: {
  initialUrl?: string;
  onUrlChange?: (url: string) => void;
  projectId?: string | null;
  onInsertComposerText?: (text: string) => void;
}) {
  const [state, setState] = useState<BrowserSessionState | null>(null);
  const [frame, setFrame] = useState<ScreencastFrame | null>(null);
  const [connected, setConnected] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [keyboardCapture, setKeyboardCapture] = useState(false);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  /** Mirror of `frame` for non-React handlers (wheel listener, clicks). */
  const frameRef = useRef<ScreencastFrame | null>(null);
  frameRef.current = frame;
  const lastReportedUrl = useRef<string | null>(null);
  const autoOpenTries = useRef(0);

  const paused = state?.paused ?? false;
  const tabs: BrowserTabInfo[] = state?.tabs ?? [];
  const hasActiveTab = state?.activeTabId != null;

  const sendInput = useCallback((input: unknown): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "browser_input", session: BROWSER_SESSION, input }));
      return true;
    }
    return false;
  }, []);

  /** Current source frame size: WS message dims first, naturalWidth fallback. */
  const frameDims = useCallback((): { width: number; height: number } | null => {
    const current = frameRef.current;
    if (current && current.width !== null && current.height !== null && current.width > 0 && current.height > 0) {
      return { width: current.width, height: current.height };
    }
    const img = imgRef.current;
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      return { width: img.naturalWidth, height: img.naturalHeight };
    }
    return null;
  }, []);

  // WS lifecycle: subscribe on mount; frames + state stream in until unmount.
  useEffect(() => {
    let closed = false;
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onopen = () => {
      if (closed) return;
      setConnected(true);
      ws.send(JSON.stringify({ type: "browser_subscribe", session: BROWSER_SESSION }));
    };
    ws.onmessage = (ev) => {
      if (closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as BrowserWsMessage;
        if (msg.session !== BROWSER_SESSION) return;
        if (msg.type === "browser_state") {
          setState(msg.state);
          if (msg.state.tabs.length === 0) setFrame(null);
        } else if (msg.type === "browser_frame") {
          setFrame({
            data: `data:${msg.mimeType};base64,${msg.data}`,
            width: typeof msg.width === "number" && msg.width > 0 ? msg.width : null,
            height: typeof msg.height === "number" && msg.height > 0 ? msg.height : null,
          });
        } else if (msg.type === "browser_takeover") {
          setState((cur) =>
            cur ? { ...cur, paused: msg.paused, takeover: msg.request ?? null } : cur,
          );
        } else if (msg.type === "browser_error") {
          setHint(msg.error);
        }
      } catch {
        /* ignore malformed frame */
      }
    };
    ws.onclose = () => {
      if (!closed) {
        setConnected(false);
        wsRef.current = null;
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    };
    return () => {
      closed = true;
      try {
        ws.close();
      } catch {
        /* noop */
      }
      wsRef.current = null;
    };
  }, []);

  // A remembered URL re-opens in the agent browser (bounded retries, honest
  // errors). No URL → no launch: the empty state never starts Chrome by itself.
  useEffect(() => {
    if (!initialUrl || !state || state.tabs.length > 0 || autoOpenTries.current >= 2) return;
    autoOpenTries.current += 1;
    void api
      .browserOpen(initialUrl, BROWSER_SESSION)
      .catch((e: unknown) => setHint(errText(e)));
  }, [initialUrl, state]);

  // Keep the URL draft + persisted tab URL in sync with the active tab.
  useEffect(() => {
    const url = state?.url;
    if (url && url !== lastReportedUrl.current) {
      lastReportedUrl.current = url;
      setDraft(url);
      onUrlChange?.(url);
    }
  }, [state?.url, onUrlChange]);

  // Transient hint auto-clears so one error never sticks to the toolbar.
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 5000);
    return () => clearTimeout(t);
  }, [hint]);

  // Wheel forwarding needs a non-passive listener (preventDefault). Scales to
  // viewport coordinates when the frame size is known, else whole-page scroll.
  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dims = frameDims();
      const rect = el.getBoundingClientRect();
      const mapped =
        dims !== null ? mapClientPointToViewport(e.clientX, e.clientY, rect, dims.width, dims.height) : null;
      sendInput(
        mapped !== null
          ? { kind: "wheel", x: mapped.x, y: mapped.y, deltaX: e.deltaX, deltaY: e.deltaY }
          : { kind: "wheel", deltaX: e.deltaX, deltaY: e.deltaY },
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [sendInput, frameDims]);

  const run = (fn: () => Promise<unknown>) => {
    fn().catch((e: unknown) => setHint(errText(e)));
  };

  const submitUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    run(() => api.browserNavigate({ session: BROWSER_SESSION, url: trimmed }));
  };

  const toggleTakeover = () => {
    if (paused) {
      run(() => api.browserResumeTakeover(BROWSER_SESSION));
    } else if (!sendInput({ kind: "takeover", active: true })) {
      setHint("Not connected to the browser session.");
    }
  };

  const toggleKeyboardCapture = () => {
    const next = !keyboardCapture;
    setKeyboardCapture(next);
    if (next) screenRef.current?.focus();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!keyboardCapture) return;
    e.preventDefault();
    e.stopPropagation();
    sendInput({ kind: "key", key: playwrightKey(e) });
  };

  const onClickScreen = (e: ReactMouseEvent<HTMLDivElement>) => {
    // Clicking the live view focuses it for keyboard input directly — no
    // separate mode toggle needed (the capture indicator follows focus).
    screenRef.current?.focus();
    if (!keyboardCapture) setKeyboardCapture(true);
    const dims = frameDims();
    if (dims === null) {
      setHint("Frame dimensions unavailable yet — clicks resume once the first frame decodes.");
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const mapped = mapClientPointToViewport(e.clientX, e.clientY, rect, dims.width, dims.height);
    if (mapped === null) return; // letterbox bar — not part of the viewport
    if (!sendInput({ kind: "click", x: mapped.x, y: mapped.y })) {
      setHint("Not connected to the browser session.");
    }
  };

  const openScreenshotLightbox = () => {
    if (!frame) return;
    setLightboxSrc(frame.data);
  };

  const runRecipePrompt = (prompt: string) => {
    if (onInsertComposerText) {
      onInsertComposerText(prompt);
      setHint("Recipe prompt inserted into the composer.");
    } else {
      setHint("No composer available to insert the recipe prompt.");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Toolbar: navigation, URL bar, takeover, keyboard capture, tools, policy, extension */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasActiveTab}
          onClick={() => run(() => api.browserNavigate({ session: BROWSER_SESSION, back: true }))}
          aria-label="Back"
          title="Back"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasActiveTab}
          onClick={() => run(() => api.browserNavigate({ session: BROWSER_SESSION, forward: true }))}
          aria-label="Forward"
          title="Forward"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasActiveTab}
          onClick={() => run(() => api.browserNavigate({ session: BROWSER_SESSION, reload: true }))}
          aria-label="Reload"
          title="Reload"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", state?.loading && "animate-spin")} />
        </Button>
        <form
          className="flex min-w-[140px] flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            submitUrl(draft);
          }}
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="example.com or localhost:3000 — opens in the isolated agent browser"
            aria-label="Agent browser URL"
            className="h-6 flex-1 px-2 font-mono text-[11px]"
          />
        </form>
        <Button
          variant={paused ? "success" : "outline"}
          size="xs"
          onClick={toggleTakeover}
          aria-label={paused ? "Resume agent" : "Pause and take over"}
          title={paused ? "Resume agent control" : "Pause the agent and take over this tab"}
        >
          {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          {paused ? "Resume agent" : "Take Over"}
        </Button>
        <Button
          variant={keyboardCapture ? "default" : "ghost"}
          size="icon-sm"
          onClick={toggleKeyboardCapture}
          aria-label="Toggle keyboard capture"
          aria-pressed={keyboardCapture}
          title={keyboardCapture ? "Keyboard capture on — keys are forwarded" : "Capture keyboard into the browser (or just click the view)"}
        >
          <Keyboard className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!frame}
          onClick={openScreenshotLightbox}
          aria-label="View screenshot fullscreen"
          title="Fullscreen screenshot"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant={recipesOpen ? "default" : "ghost"}
          size="icon-sm"
          onClick={() => setRecipesOpen((v) => !v)}
          aria-label="Toggle browser recipes"
          aria-pressed={recipesOpen}
          title="Saved browser recipes"
        >
          <ChefHat className="h-3.5 w-3.5" />
        </Button>
        <ExtensionPopover onHint={setHint} />
        <PolicyPopover onSaved={() => setHint(null)} />
        <span
          className={cn(
            "ml-1 h-1.5 w-1.5 shrink-0 rounded-full",
            connected ? "bg-[var(--success)]" : "bg-[var(--warning)]",
          )}
          title={connected ? "Browser session connected" : "Connecting…"}
          aria-label={connected ? "Browser session connected" : "Connecting"}
        />
      </div>

      {/* Tab strip */}
      {tabs.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] px-2 py-1">
          {tabs.map((t) => (
            <span
              key={t.id}
              className={cn(
                "flex max-w-[180px] shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px]",
                t.active
                  ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
              )}
            >
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer truncate text-left"
                title={t.url}
                onClick={() => run(() => api.browserNavigate({ session: BROWSER_SESSION, tabId: t.id }))}
              >
                {t.title || t.url || t.id}
              </button>
              <button
                type="button"
                aria-label={`Close tab ${t.title || t.id}`}
                title="Close tab"
                className="cursor-pointer text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                onClick={() => run(() => api.browserClose(t.id, BROWSER_SESSION))}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {/* Recipes drawer (saved + starter browser recipes) */}
      {recipesOpen ? (
        <div className="flex max-h-[45%] min-h-0 shrink-0 flex-col">
          <BrowserRecipesPanel
            projectId={projectId ?? null}
            onRunPrompt={runRecipePrompt}
            onError={(message) => setHint(message)}
          />
        </div>
      ) : null}

      {/* Transient error / info strip */}
      {hint ? (
        <div className="shrink-0 border-b border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-2.5 py-1 text-[11px] text-[var(--warning-text)]">
          {hint}
        </div>
      ) : null}

      {/* Screencast surface (input forwarding target) */}
      <div
        ref={screenRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={onClickScreen}
        className={cn(
          "relative min-h-0 flex-1 overflow-hidden bg-[var(--canvas)] outline-none",
          keyboardCapture && "ring-2 ring-inset ring-[var(--ring)]",
        )}
      >
        {/* Loading indicator: thin bar while the active tab is navigating */}
        {state?.loading ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-[var(--surface-recessed)]">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--primary)]" />
          </div>
        ) : null}
        {frame ? (
          <img
            ref={imgRef}
            src={frame.data}
            alt="Live agent browser screencast"
            draggable={false}
            className="h-full w-full select-none object-contain"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <Globe className="h-5 w-5 text-[var(--subtle-foreground)]" />
            <p className="text-xs text-[var(--muted-foreground)]">
              {connected ? "No tabs open in the agent browser." : "Connecting to the browser session…"}
            </p>
            <p className="max-w-[300px] text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
              Enter a URL above to launch the isolated agent browser; screencast frames stream here while the
              agent (or you) browse. Click the view to interact — clicks, wheel and keys are forwarded.
            </p>
          </div>
        )}
        {paused ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center p-2">
            <span className="flex items-center gap-1 rounded-full border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-2.5 py-0.5 text-[10px] text-[var(--warning-text)]">
              <MousePointerClick className="h-3 w-3" />
              Take Over active — clicks, wheel and keys are forwarded to Chromium
            </span>
          </div>
        ) : null}
      </div>

      <ScreenshotLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// MV3 extension pairing + driver switch popover
// ---------------------------------------------------------------------------

function ExtensionPopover({ onHint }: { onHint: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<BrowserExtensionStatus | null>(null);
  const [pairing, setPairing] = useState<{ token: string; wsUrl: string; expiresInSec: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.extensionStatus());
      setError(null);
    } catch (e: unknown) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setPairing(null);
    void refresh();
  }, [open, refresh]);

  const generateToken = async () => {
    setBusy(true);
    setError(null);
    try {
      setPairing(await api.extensionPair());
      await refresh();
    } catch (e: unknown) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      setPairing(null);
      await api.extensionDisconnect();
      await refresh();
      onHint("Browser extension disconnected.");
    } catch (e: unknown) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const switchDriver = async (source: "managed" | "extension") => {
    if (status?.driverSource === source) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.extensionSetDriver(source));
      onHint(source === "extension" ? "Using the Chrome extension as browser driver." : "Using managed Chromium as browser driver.");
    } catch (e: unknown) {
      setError(errText(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.connected === true;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Browser extension bridge"
        title="Chrome extension bridge + driver source"
        className={cn(
          "relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
          open && "bg-[var(--state-hover)] text-[var(--foreground)]",
        )}
      >
        <Plug className="h-3.5 w-3.5" />
        <span
          className={cn(
            "absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full",
            connected ? "bg-[var(--success)]" : "bg-[var(--subtle-foreground)]",
          )}
          aria-label={connected ? "Extension connected" : "Extension not connected"}
        />
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-80 p-3">
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-medium text-[var(--foreground)]">Chrome extension bridge</p>

          {/* Connection status */}
          <div className="flex flex-col gap-0.5 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5 text-[10px]">
            <span className="flex items-center gap-1.5">
              <span
                className={cn("h-1.5 w-1.5 rounded-full", connected ? "bg-[var(--success)]" : "bg-[var(--warning)]")}
              />
              <span className="text-[var(--foreground)]">{connected ? "Extension connected" : "No extension connected"}</span>
            </span>
            {status?.extensionVersion ? (
              <span className="text-[var(--muted-foreground)]">
                Version {status.extensionVersion} · {status.activeTabCount} tab{status.activeTabCount === 1 ? "" : "s"}
                {status.paused ? " · paused" : ""}
              </span>
            ) : null}
            {status?.hasPendingToken && !connected ? (
              <span className="text-[var(--warning-text)]">A pairing token is pending — paste it into the extension popup.</span>
            ) : null}
          </div>

          {/* Driver source switch */}
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">Browser driver</span>
            <div className="flex gap-1">
              {(
                [
                  { id: "managed" as const, label: "Managed Chromium" },
                  { id: "extension" as const, label: "Chrome Extension" },
                ]
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={busy || (option.id === "extension" && !connected)}
                  aria-pressed={status?.driverSource === option.id}
                  onClick={() => void switchDriver(option.id)}
                  className={cn(
                    "flex-1 cursor-pointer rounded-md border px-2 py-1 text-[10px] transition disabled:cursor-not-allowed disabled:opacity-40",
                    status?.driverSource === option.id
                      ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {/* Pairing token */}
          <div className="flex flex-col gap-1.5">
            {pairing ? (
              <>
                <span className="text-[10px] text-[var(--muted-foreground)]">
                  One-time token (expires in {pairing.expiresInSec}s) — paste it into the Noodlecup extension popup:
                </span>
                <div className="flex items-center gap-1">
                  <code className="min-w-0 flex-1 truncate rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-1 font-mono text-[10px] text-[var(--foreground)]">
                    {pairing.token}
                  </code>
                  <CopyButton text={pairing.token} label="Copy token" />
                </div>
                <div className="flex items-center gap-1">
                  <code className="min-w-0 flex-1 truncate rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-1 font-mono text-[10px] text-[var(--muted-foreground)]">
                    {pairing.wsUrl}
                  </code>
                  <CopyButton text={pairing.wsUrl} label="Copy bridge URL" />
                </div>
              </>
            ) : (
              <p className="text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
                Generate a one-time pairing token, then connect the Noodlecup MV3 extension (loopback only, 5-minute
                TTL, single use).
              </p>
            )}
            {error ? <p className="text-[10px] text-[var(--destructive-text)]">{error}</p> : null}
            <div className="flex justify-end gap-1.5">
              <Button variant="outline" size="xs" disabled={busy} onClick={() => void generateToken()}>
                {busy && !pairing ? "Generating…" : pairing ? "New token" : "Generate pairing token"}
              </Button>
              {connected ? (
                <Button variant="destructive" size="xs" disabled={busy} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Domain allow/deny policy popover (per live session / per project)
// ---------------------------------------------------------------------------

function PolicyPopover({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<BrowserPolicy | null>(null);
  const [allowText, setAllowText] = useState("");
  const [denyText, setDenyText] = useState("");
  const [loopback, setLoopback] = useState(false);
  const [privateNet, setPrivateNet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .browserPolicy(BROWSER_SESSION)
      .then((p) => {
        if (cancelled) return;
        setPolicy(p);
        setAllowText((p.allowedDomains ?? []).join("\n"));
        setDenyText((p.deniedDomains ?? []).join("\n"));
        setLoopback(p.allowLoopback === true);
        setPrivateNet(p.allowPrivateNetworks === true);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const lines = (text: string) =>
        text
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
      const allow = lines(allowText);
      const deny = lines(denyText);
      const next: BrowserPolicy = {
        ...(allow.length > 0 ? { allowedDomains: allow } : {}),
        ...(deny.length > 0 ? { deniedDomains: deny } : {}),
        allowLoopback: loopback,
        allowPrivateNetworks: privateNet,
        ...(policy?.permissionMode ? { permissionMode: policy.permissionMode } : {}),
        ...(policy?.allowEvalJs !== undefined ? { allowEvalJs: policy.allowEvalJs } : {}),
      };
      await api.setBrowserPolicy(BROWSER_SESSION, next);
      onSaved();
      setOpen(false);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Browser domain policy"
        title="Domain allow/deny policy"
        className={cn(
          "flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
          open && "bg-[var(--state-hover)] text-[var(--foreground)]",
        )}
      >
        <Shield className="h-3.5 w-3.5" />
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-72 p-3">
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-medium text-[var(--foreground)]">Browser domain policy</p>
          <p className="text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
            Applied to every navigation in this browser session. Cloud-metadata endpoints stay blocked no matter
            what.
          </p>
          <label className="flex flex-col gap-1 text-[10px] text-[var(--muted-foreground)]">
            Allowed domains (empty = all public)
            <Textarea
              value={allowText}
              onChange={(e) => setAllowText(e.target.value)}
              placeholder={"example.com\n*.docs.example.org"}
              rows={3}
              className="px-2 py-1 font-mono text-[10px]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[10px] text-[var(--muted-foreground)]">
            Denied domains (always win)
            <Textarea
              value={denyText}
              onChange={(e) => setDenyText(e.target.value)}
              placeholder={"evil.example"}
              rows={2}
              className="px-2 py-1 font-mono text-[10px]"
            />
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
            <input
              type="checkbox"
              checked={loopback}
              onChange={(e) => setLoopback(e.target.checked)}
              className="accent-[var(--primary)]"
            />
            Allow localhost / loopback dev servers
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
            <input
              type="checkbox"
              checked={privateNet}
              onChange={(e) => setPrivateNet(e.target.checked)}
              className="accent-[var(--primary)]"
            />
            Allow private network addresses (RFC1918/ULA)
          </label>
          {error ? <p className="text-[10px] text-[var(--destructive-text)]">{error}</p> : null}
          <div className="flex justify-end">
            <Button variant="default" size="xs" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save policy"}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Simple Preview (original sandboxed iframe mode)
// ---------------------------------------------------------------------------

/**
 * Embedded safe URL preview: only `http(s)` URLs survive `normalizePreviewUrl`,
 * the iframe is fully sandboxed, and back/forward/reload/open-external give it
 * real browser ergonomics. Sites that block framing show a calm note instead
 * of a broken frame.
 */
function SimplePreviewBrowser({
  initialUrl,
  onUrlChange,
}: {
  initialUrl?: string;
  onUrlChange?: (url: string) => void;
}) {
  const [history, setHistory] = useState<string[]>(initialUrl ? [initialUrl] : []);
  const [index, setIndex] = useState(initialUrl ? 0 : -1);
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [frameKey, setFrameKey] = useState(0);

  const current = index >= 0 ? (history[index] ?? null) : null;

  const navigate = useCallback(
    (raw: string) => {
      const result = normalizePreviewUrl(raw);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setHistory((cur) => {
        const next = [...cur.slice(0, index + 1), result.url];
        setIndex(next.length - 1);
        return next;
      });
      setDraft(result.url);
      setFrameKey((k) => k + 1);
      onUrlChange?.(result.url);
    },
    [index, onUrlChange],
  );

  // Keep the draft in sync when history moves via back/forward.
  useEffect(() => {
    setDraft(current ?? "");
    setError(null);
  }, [current]);

  const go = (delta: number) => {
    setIndex((cur) => {
      const next = cur + delta;
      if (next < 0 || next >= history.length) return cur;
      setDraft(history[next] ?? "");
      setFrameKey((k) => k + 1);
      const url = history[next];
      if (url) onUrlChange?.(url);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* URL bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Button variant="ghost" size="icon-sm" disabled={index <= 0} onClick={() => go(-1)} aria-label="Back" title="Back">
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={index < 0 || index >= history.length - 1} onClick={() => go(1)} aria-label="Forward" title="Forward">
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!current}
          onClick={() => setFrameKey((k) => k + 1)}
          aria-label="Reload"
          title="Reload"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
        <form
          className="flex min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(draft);
          }}
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="https://example.com or localhost:3000"
            aria-label="Preview URL"
            className={cn("h-6 flex-1 px-2 font-mono text-[11px]", error && "border-[var(--surface-destructive-border)]")}
          />
        </form>
        {current ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => window.open(current, "_blank", "noopener,noreferrer")}
            aria-label="Open in external browser"
            title="Open in external browser"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {error ? (
        <div className="shrink-0 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2.5 py-1 text-[11px] text-[var(--destructive-text)]">
          {error}
        </div>
      ) : null}

      {/* Sandboxed frame */}
      <div className="min-h-0 flex-1 bg-[var(--canvas)]">
        {current ? (
          <iframe
            key={frameKey}
            ref={iframeRef}
            src={current}
            title={`Preview: ${current}`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-xs text-[var(--muted-foreground)]">Enter a URL above to preview it here.</p>
            <p className="max-w-[280px] text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
              Only <span className="font-mono">http://</span> and <span className="font-mono">https://</span> pages can be
              embedded. Sites that refuse framing will look blank — use Open external for those.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
