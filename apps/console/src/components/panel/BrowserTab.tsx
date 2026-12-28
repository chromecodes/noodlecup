import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChefHat,
  Code,
  ExternalLink,
  Globe,
  Keyboard,
  Maximize,
  Maximize2,
  Monitor,
  MousePointerClick,
  Pause,
  Play,
  Plug,
  RefreshCw,
  Shield,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import type { BrowserExtensionStatus, BrowserPolicy, BrowserSessionState, BrowserTabInfo } from "@noodlecup/domain";
import { api, wsUrl, type BrowserWsMessage } from "../../api.js";
import { mapClientPointToViewport, playwrightKey } from "../../lib/browserPointer.js";
import { normalizePreviewUrl } from "../../lib/browserUrl.js";
import { formatUiContextPrompt, normalizeUiContextChip, type UiContextChip } from "../../lib/uiContextChip.js";
import { cn } from "../../lib/cn.js";
import {
  getDesktopBridge,
  type DesktopBridge,
  type DesktopBrowserViewState,
  type DesktopViewportMode,
} from "../../lib/desktopBridge.js";
import { useOverlayOcclusion } from "../../state/useOverlayOcclusion.js";
import { Button } from "../ui/button.js";
import { Input, Textarea } from "../ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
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
const VIEWPORT_STORAGE_KEY = "noodlecup:browser-viewport-mode";
const PARTITION_STORAGE_KEY = "noodlecup:browser-partition";

type ViewMode = "live" | "preview";

const PARTITION_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "work", label: "Work" },
  { value: "personal", label: "Personal" },
  { value: "project", label: "Project" },
] as const;
type PartitionValue = (typeof PARTITION_OPTIONS)[number]["value"];

function loadViewportMode(): DesktopViewportMode {
  try {
    const value = localStorage.getItem(VIEWPORT_STORAGE_KEY);
    if (value === "desktop" || value === "mobile" || value === "fullscreen") return value;
  } catch {
    /* storage unavailable */
  }
  return "desktop";
}

function saveViewportMode(mode: DesktopViewportMode): void {
  try {
    localStorage.setItem(VIEWPORT_STORAGE_KEY, mode);
  } catch {
    /* storage unavailable */
  }
}

function loadPartition(): PartitionValue {
  try {
    const value = localStorage.getItem(PARTITION_STORAGE_KEY);
    if (PARTITION_OPTIONS.some((opt) => opt.value === value)) return value as PartitionValue;
  } catch {
    /* storage unavailable */
  }
  return "default";
}

function savePartition(partition: PartitionValue): void {
  try {
    localStorage.setItem(PARTITION_STORAGE_KEY, partition);
  } catch {
    /* storage unavailable */
  }
}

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

/** Transient request that navigates the in-app Browser tab to a clicked link. */
export interface BrowserOpenRequest {
  url: string;
  nonce: number;
}

export function BrowserTab({
  viewId,
  active = true,
  initialUrl,
  openUrlRequest,
  onUrlChange,
  projectId,
  onInsertComposerText,
  onAttachUiContextChip,
}: {
  /** Stable native WebContentsView id (threadId:tabId) from RightPanel. */
  viewId?: string;
  /** False while another panel tab is active (immediately hides native view). */
  active?: boolean;
  initialUrl?: string;
  /** One-shot navigation request (monotonic `nonce`) from thread workspace links. */
  openUrlRequest?: BrowserOpenRequest | null;
  /** Remember the last navigated URL on the tab (persisted prefs). */
  onUrlChange?: (url: string) => void;
  /** Project scope for the saved-recipes drawer. */
  projectId?: string | null;
  /** "Run in chat" from the recipes drawer inserts into the composer. */
  onInsertComposerText?: (text: string) => void;
  /**
   * Phase T9 D3: when provided, the Element Picker attaches a structured,
   * removable UI-context chip to the composer draft instead of dumping raw
   * text inline (falls back to the text path when absent).
   */
  onAttachUiContextChip?: (chip: UiContextChip) => void;
}) {
  const [mode, setMode] = useState<ViewMode>(loadMode);
  const desktopBridge = getDesktopBridge();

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
        desktopBridge ? (
          <NativeAgentBrowser
            bridge={desktopBridge}
            viewId={viewId ?? "global:browser"}
            active={active}
            initialUrl={initialUrl}
            openUrlRequest={openUrlRequest ?? null}
            onUrlChange={onUrlChange}
            projectId={projectId}
            onInsertComposerText={onInsertComposerText}
            {...(onAttachUiContextChip ? { onAttachUiContextChip } : {})}
          />
        ) : (
          <LiveAgentBrowser
            initialUrl={initialUrl}
            openUrlRequest={openUrlRequest ?? null}
            onUrlChange={onUrlChange}
            projectId={projectId}
            onInsertComposerText={onInsertComposerText}
          />
        )
      ) : (
        <SimplePreviewBrowser
          initialUrl={initialUrl}
          openUrlRequest={openUrlRequest ?? null}
          onUrlChange={onUrlChange}
        />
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
// Shared BrowserTab controls: viewport switcher + login partition selector
// ---------------------------------------------------------------------------

function ViewportSwitcher({
  mode,
  onChange,
}: {
  mode: DesktopViewportMode;
  onChange: (mode: DesktopViewportMode) => void;
}) {
  const options: Array<{
    id: DesktopViewportMode;
    label: string;
    title: string;
    icon: typeof Monitor;
  }> = [
    { id: "desktop", label: "Desktop", title: "Desktop viewport", icon: Monitor },
    { id: "mobile", label: "Mobile", title: "Mobile viewport (390×844)", icon: Smartphone },
    { id: "fullscreen", label: "Fullscreen", title: "Fullscreen viewport (Escape exits)", icon: Maximize },
  ];
  return (
    <div
      role="group"
      aria-label="Browser viewport mode"
      className="flex shrink-0 items-center gap-0.5 rounded-md border border-[var(--border-hairline)] p-0.5"
    >
      {options.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={mode === option.id}
            title={option.title}
            onClick={() => onChange(option.id)}
            className={cn(
              "flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[10px] transition",
              mode === option.id
                ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
            )}
          >
            <Icon className="h-3 w-3" />
            <span className="hidden sm:inline">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function PartitionSelect({
  value,
  onChange,
}: {
  value: PartitionValue;
  onChange: (value: PartitionValue) => void;
}) {
  return (
    <Select
      value={value}
      items={toSelectItems(PARTITION_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })))}
      onValueChange={(next) => {
        if (typeof next === "string" && PARTITION_OPTIONS.some((opt) => opt.value === next)) {
          onChange(next as PartitionValue);
        }
      }}
    >
      <SelectTrigger
        aria-label="Login profile"
        title="Login profile (persistent cookie partition)"
        className="h-6 w-[96px] gap-1 rounded-md px-1.5 py-0 text-[10px]"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PARTITION_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---------------------------------------------------------------------------
// Native Electron Agent Browser (WebContentsView placeholder + IPC bridge)
// ---------------------------------------------------------------------------

function NativeAgentBrowser({
  bridge,
  viewId,
  active = true,
  initialUrl,
  openUrlRequest,
  onUrlChange,
  projectId,
  onInsertComposerText,
  onAttachUiContextChip,
}: {
  bridge: DesktopBridge;
  viewId: string;
  active?: boolean;
  initialUrl?: string;
  openUrlRequest?: BrowserOpenRequest | null;
  onUrlChange?: (url: string) => void;
  projectId?: string | null;
  onInsertComposerText?: (text: string) => void;
  /** Phase T9 D3: structured removable UI-context chip seam. */
  onAttachUiContextChip?: (chip: UiContextChip) => void;
}) {
  const [viewState, setViewState] = useState<DesktopBrowserViewState | null>(null);
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [hint, setHint] = useState<string | null>(null);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [viewportMode, setViewportMode] = useState<DesktopViewportMode>(loadViewportMode);
  const [partition, setPartition] = useState<PartitionValue>(loadPartition);
  const [occluded, setOccluded] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<DesktopBrowserViewState | null>(null);
  viewRef.current = viewState;
  const viewportRef = useRef(viewportMode);
  viewportRef.current = viewportMode;
  const partitionRef = useRef(partition);
  partitionRef.current = partition;
  const visibleRef = useRef(false);
  const autoTried = useRef(false);
  const lastOpenNonce = useRef<number | null>(null);
  const lastReportedUrl = useRef<string | null>(null);
  const hasView = viewState !== null;

  // Persistent bridge subscription: state pushes for this view only.
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = bridge.browser.onState((state) => {
      if (state.id !== viewId) return;
      setViewState(state);
      if (state.viewportMode && state.viewportMode !== viewportRef.current) {
        setViewportMode(state.viewportMode);
        saveViewportMode(state.viewportMode);
      }
    });
    void bridge.browser
      .getState(viewId)
      .then((state) => {
        if (cancelled || !state) return;
        setViewState(state);
        if (state.url) setDraft(state.url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge, viewId]);

  // Hide the native view when the component unmounts (preview switch, tab
  // close, panel collapse) — hiding keeps warm views alive in the host LRU.
  useEffect(
    () => () => {
      visibleRef.current = false;
      void bridge.browser.setVisible(viewId, false).catch(() => {});
    },
    [bridge, viewId],
  );

  const ensureView = useCallback(
    (raw: string) => {
      const url = raw.trim();
      if (!url) return;
      void bridge.browser
        .ensure({
          id: viewId,
          url,
          partition: partitionRef.current,
          viewportMode: viewportRef.current,
        })
        .then((state) => {
          if (state) {
            setViewState(state);
            setDraft(state.url || url);
          } else {
            setHint("Blocked URL or unable to open the native browser view.");
          }
        })
        .catch((e: unknown) => setHint(errText(e)));
    },
    [bridge, viewId],
  );

  // Lazily open a remembered URL on first mount (never creates a view empty).
  useEffect(() => {
    if (!initialUrl || viewState || autoTried.current) return;
    autoTried.current = true;
    ensureView(initialUrl);
  }, [initialUrl, viewState, ensureView]);

  // Explicit link click from the thread workspace: create or navigate warm view.
  useEffect(() => {
    if (!openUrlRequest || openUrlRequest.nonce === lastOpenNonce.current) return;
    lastOpenNonce.current = openUrlRequest.nonce;
    autoTried.current = true;
    ensureView(openUrlRequest.url);
  }, [openUrlRequest, ensureView]);

  // Keep URL draft + persisted tab URL in sync with the native view state.
  useEffect(() => {
    const url = viewState?.url;
    if (url && url !== lastReportedUrl.current) {
      lastReportedUrl.current = url;
      setDraft(url);
      onUrlChange?.(url);
    }
  }, [viewState?.url, onUrlChange]);

  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 5000);
    return () => clearTimeout(t);
  }, [hint]);

  // Occlude the native view whenever a dialog/menu/popover/select is open.
  useOverlayOcclusion(hasView, setOccluded);

  const syncBounds = useCallback(() => {
    if (!viewRef.current) return;
    if (!active) {
      if (visibleRef.current) {
        visibleRef.current = false;
        void bridge.browser.setVisible(viewId, false).catch(() => {});
      }
      return;
    }
    const el = slotRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const bounds =
      rect.width > 0 && rect.height > 0
        ? {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null;
    void bridge.browser.setBounds(viewId, bounds).catch(() => {});
    const shouldShow = bounds !== null && !occluded;
    if (shouldShow !== visibleRef.current) {
      visibleRef.current = shouldShow;
      void bridge.browser.setVisible(viewId, shouldShow).catch(() => {});
    }
  }, [bridge, viewId, active, occluded]);

  // Sync native bounds via ResizeObserver (resize/panel drag/recipe drawer)
  // and re-evaluate visibility whenever occlusion flips.
  useEffect(() => {
    if (!viewState) return;
    syncBounds();
    const el = slotRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => syncBounds());
      observer.observe(el);
    }
    window.addEventListener("resize", syncBounds);
    window.addEventListener("scroll", syncBounds, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncBounds);
      window.removeEventListener("scroll", syncBounds, true);
    };
  }, [viewState, syncBounds]);

  const navigate = useCallback(
    (input: { url?: string; back?: boolean; forward?: boolean; reload?: boolean }) => {
      void bridge.browser
        .navigate(viewId, input)
        .then((state) => {
          if (state) setViewState(state);
        })
        .catch((e: unknown) => setHint(errText(e)));
    },
    [bridge, viewId],
  );

  const submitUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!viewRef.current) ensureView(trimmed);
    else navigate({ url: trimmed });
  };

  const changeViewport = (next: DesktopViewportMode) => {
    setViewportMode(next);
    saveViewportMode(next);
    viewportRef.current = next;
    if (viewRef.current) {
      void bridge.browser.setViewportMode(viewId, next).catch((e: unknown) => setHint(errText(e)));
    }
  };

  // Escape exits fullscreen cleanly even when focus is in the DOM toolbar.
  useEffect(() => {
    if (viewportMode !== "fullscreen") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        changeViewport("desktop");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportMode, viewId]);

  const changePartition = (next: PartitionValue) => {
    setPartition(next);
    savePartition(next);
    partitionRef.current = next;
    if (viewRef.current) {
      void bridge.browser
        .setPartition(viewId, next)
        .then((state) => {
          if (state) setViewState(state);
        })
        .catch((e: unknown) => setHint(errText(e)));
    } else {
      setHint(`Login profile "${next}" will be used for the next tab.`);
    }
  };

  const clearPartitionCookies = () => {
    void bridge.browser
      .clearPartition(partition)
      .then(() => setHint(`Cleared cookies and cache for profile "${partition}".`))
      .catch((e: unknown) => setHint(errText(e)));
  };

  const toggleDevTools = () => {
    if (!viewRef.current) {
      setHint("Open a URL before opening DevTools.");
      return;
    }
    void bridge.browser
      .toggleDevTools(viewId)
      .then((open) => setHint(open ? "Detached DevTools opened." : "DevTools closed."))
      .catch((e: unknown) => setHint(errText(e)));
  };

  const pickElement = () => {
    if (!viewRef.current) {
      setHint("Open a URL before picking an element.");
      return;
    }
    if (typeof bridge.browser.pickElement !== "function") {
      setHint("Element picker is unavailable in this desktop build.");
      return;
    }
    setHint("Click an element in the preview (Esc to cancel)…");
    void bridge.browser
      .pickElement(viewId)
      .then((raw) => {
        if (!raw) {
          setHint("Element pick cancelled.");
          return;
        }
        const chip = normalizeUiContextChip(raw);
        if (onAttachUiContextChip) {
          // Phase T9 D3: structured removable chip (keeps T3 #10366/#23139
          // partial-safe guarantees — a chip always exists, even w/o screenshot).
          onAttachUiContextChip(chip);
          setHint(`Attached ${chip.selector}${chip.reactSource ? ` (${chip.reactSource.file}:${chip.reactSource.line})` : ""} as a composer chip.`);
          return;
        }
        const prompt = formatUiContextPrompt(chip);
        if (onInsertComposerText) {
          onInsertComposerText(prompt);
          setHint(`Inserted ${chip.selector}${chip.reactSource ? ` (${chip.reactSource.file}:${chip.reactSource.line})` : ""} into composer.`);
        } else {
          setHint(`Picked ${chip.selector}, but no composer is active.`);
        }
      })
      .catch((e: unknown) => setHint(errText(e)));
  };

  const runRecipePrompt = (prompt: string) => {
    if (onInsertComposerText) {
      onInsertComposerText(prompt);
      setHint("Recipe prompt inserted into the composer.");
    } else {
      setHint("No composer available to insert the recipe prompt.");
    }
  };

  const loading = viewState?.loading ?? false;

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col",
        viewportMode === "fullscreen" && "fixed inset-0 z-40 bg-[var(--background)]",
      )}
    >
      {/* Toolbar: navigation, URL, viewport switcher, DevTools, login profile, tools */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!viewState?.canGoBack}
          onClick={() => navigate({ back: true })}
          aria-label="Back"
          title="Back"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!viewState?.canGoForward}
          onClick={() => navigate({ forward: true })}
          aria-label="Forward"
          title="Forward"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasView}
          onClick={() => navigate({ reload: true })}
          aria-label="Reload"
          title="Reload"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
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
            placeholder="example.com or localhost:5173 — opens in the native browser view"
            aria-label="Native browser URL"
            className="h-6 flex-1 px-2 font-mono text-[11px]"
          />
        </form>
        <ViewportSwitcher mode={viewportMode} onChange={changeViewport} />
        {typeof bridge.browser.pickElement === "function" ? (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={!hasView}
            onClick={pickElement}
            aria-label="Pick UI element for composer"
            title="Pick UI element (React file:line + CSS + screenshot)"
          >
            <MousePointerClick className="h-3.5 w-3.5" />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!hasView}
          onClick={toggleDevTools}
          aria-label="Toggle browser DevTools"
          title="Toggle DevTools (detached)"
        >
          <Code className="h-3.5 w-3.5" />
        </Button>
        <PartitionSelect value={partition} onChange={changePartition} />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={clearPartitionCookies}
          aria-label="Clear login profile cookies"
          title={`Clear cookies + cache for profile "${partition}"`}
        >
          <Trash2 className="h-3.5 w-3.5" />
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
          className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--success)]"
          title="Native browser view ready"
          aria-label="Native browser view ready"
        />
      </div>

      {recipesOpen ? (
        <div className="flex max-h-[45%] min-h-0 shrink-0 flex-col">
          <BrowserRecipesPanel
            projectId={projectId ?? null}
            onRunPrompt={runRecipePrompt}
            onError={(message) => setHint(message)}
          />
        </div>
      ) : null}

      {hint ? (
        <div className="shrink-0 border-b border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-2.5 py-1 text-[11px] text-[var(--warning-text)]">
          {hint}
        </div>
      ) : null}

      {/* Native WebContentsView slot: pointer-events pass through to the
          compositor view; ResizeObserver keeps bounds in sync. */}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--canvas)]">
        {loading ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-[var(--surface-recessed)]">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--primary)]" />
          </div>
        ) : null}
        {!hasView ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <Globe className="h-5 w-5 text-[var(--subtle-foreground)]" />
            <p className="text-xs text-[var(--muted-foreground)]">
              Native browser view — enter a URL above to open it at full compositor speed.
            </p>
            <p className="max-w-[320px] text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
              Logins persist per profile partition, DevTools toggle from the toolbar, and agents can inspect the
              same tabs over loopback CDP.
            </p>
          </div>
        ) : null}
        <div
          ref={slotRef}
          data-desktop-browser-slot={viewId}
          className={cn("h-full w-full", !hasView && "invisible")}
        />
      </div>
    </div>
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
  openUrlRequest,
  onUrlChange,
  projectId,
  onInsertComposerText,
}: {
  initialUrl?: string;
  openUrlRequest?: BrowserOpenRequest | null;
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
  const [viewportMode, setViewportMode] = useState<DesktopViewportMode>(loadViewportMode);
  const [partition, setPartition] = useState<PartitionValue>(loadPartition);
  const appliedViewport = useRef<string>("");
  const wsRef = useRef<WebSocket | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  /** Mirror of `frame` for non-React handlers (wheel listener, clicks). */
  const frameRef = useRef<ScreencastFrame | null>(null);
  frameRef.current = frame;
  const lastReportedUrl = useRef<string | null>(null);
  const lastOpenNonce = useRef<number | null>(null);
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

  // Explicit link click from the thread workspace: open or navigate active tab.
  useEffect(() => {
    if (!openUrlRequest || openUrlRequest.nonce === lastOpenNonce.current) return;
    if (!state) return;
    lastOpenNonce.current = openUrlRequest.nonce;
    autoOpenTries.current = 2;
    setDraft(openUrlRequest.url);
    const req =
      state.tabs.length > 0
        ? api.browserNavigate({ session: BROWSER_SESSION, url: openUrlRequest.url })
        : api.browserOpen(openUrlRequest.url, BROWSER_SESSION);
    void req.catch((e: unknown) => setHint(errText(e)));
  }, [openUrlRequest, state]);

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

  // Apply the viewport preset to the server-side CDP driver whenever a tab is
  // live and the mode changed (Mobile = 390×844 @2x + touch). Keyed by tab so
  // a newly opened/activated tab gets the current preset too.
  const activeTabId = state?.activeTabId ?? null;
  useEffect(() => {
    if (!activeTabId) return;
    const key = `${activeTabId}:${viewportMode}`;
    if (appliedViewport.current === key) return;
    appliedViewport.current = key;
    void api
      .browserSetViewport({ session: BROWSER_SESSION, tabId: activeTabId, mode: viewportMode })
      .catch((e: unknown) => setHint(errText(e)));
  }, [activeTabId, viewportMode]);

  const changeViewport = (next: DesktopViewportMode) => {
    setViewportMode(next);
    saveViewportMode(next);
  };

  // Escape exits fullscreen viewport back to docked desktop mode.
  useEffect(() => {
    if (viewportMode !== "fullscreen") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        changeViewport("desktop");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewportMode]);

  const changePartition = (next: PartitionValue) => {
    setPartition(next);
    savePartition(next);
    setHint(`Login profile "${next}" selected — persistent partitions apply in the Noodlecup desktop app; web mode shares one session.`);
  };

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
    <div
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col",
        viewportMode === "fullscreen" && "fixed inset-0 z-40 bg-[var(--background)]",
      )}
    >
      {/* Toolbar: navigation, URL bar, viewport switcher, DevTools, login profile, takeover, tools, policy, extension */}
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
        <ViewportSwitcher mode={viewportMode} onChange={changeViewport} />
        <Button
          variant="ghost"
          size="icon-sm"
          disabled
          aria-label="Toggle browser DevTools"
          title="DevTools are available inside the Noodlecup desktop app"
        >
          <Code className="h-3.5 w-3.5" />
        </Button>
        <PartitionSelect value={partition} onChange={changePartition} />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() =>
            setHint("Clear cookies is available in the Noodlecup desktop app; web mode shares one session.")
          }
          aria-label="Clear login profile cookies"
          title="Clear cookies (desktop app)"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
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

      {/* Screencast surface (input forwarding target): desktop fills the
          panel, mobile centers a 390×844 frame, fullscreen fills the app. */}
      <div
        className={cn(
          "relative flex min-h-0 flex-1 overflow-hidden bg-[var(--canvas)]",
          viewportMode === "mobile" && "items-center justify-center p-3",
        )}
      >
      <div
        ref={screenRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={onClickScreen}
        className={cn(
          "relative overflow-hidden bg-[var(--canvas)] outline-none",
          viewportMode === "mobile"
            ? "aspect-[390/844] h-full max-h-full w-auto max-w-full rounded-[18px] border border-[var(--border)] shadow-xl"
            : "min-h-0 w-full flex-1",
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
  openUrlRequest,
  onUrlChange,
}: {
  initialUrl?: string;
  openUrlRequest?: BrowserOpenRequest | null;
  onUrlChange?: (url: string) => void;
}) {
  const [history, setHistory] = useState<string[]>(initialUrl ? [initialUrl] : []);
  const [index, setIndex] = useState(initialUrl ? 0 : -1);
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastOpenNonce = useRef<number | null>(null);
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

  // Explicit link click from the thread workspace.
  useEffect(() => {
    if (!openUrlRequest || openUrlRequest.nonce === lastOpenNonce.current) return;
    lastOpenNonce.current = openUrlRequest.nonce;
    navigate(openUrlRequest.url);
  }, [openUrlRequest, navigate]);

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
