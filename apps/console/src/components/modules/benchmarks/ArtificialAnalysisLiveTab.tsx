import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw, ShieldAlert } from "lucide-react";
import { benchmarkSourceLabel, formatBenchmarkAge, formatBenchmarkNumber, formatBenchmarkTokens, formatBenchmarkUsdPer1m } from "../../../lib/benchmarks.js";
import {
  getDesktopBridge,
  openExternalUrl,
  type DesktopBridge,
  type DesktopBrowserViewState,
} from "../../../lib/desktopBridge.js";
import { useOverlayOcclusion } from "../../../state/useOverlayOcclusion.js";
import { CopyButton } from "../../CopyButton.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import {
  AA_DOCS_URL,
  AA_LEADERBOARD_URL,
  AA_MCP_URL,
  AA_MODELS_URL,
  useBenchmarks,
} from "./BenchmarksContext.js";

const AA_VIEW_ID = "module:benchmarks:artificial-analysis";
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Dual-mode Live Artificial Analysis tab (docs/benchmark-module-blueprint.md §1 & §3.5).
 *
 * Artificial Analysis sends `X-Frame-Options: SAMEORIGIN` and
 * `Content-Security-Policy: frame-ancestors 'self' https://us.posthog.com`,
 * so we NEVER ship a broken blank `<iframe>`.
 * - Electron Desktop: renders inside Noodlecup's native `WebContentsView` via `getDesktopBridge()`.
 * - Web-only: shows an honest framing notice, external links, copyable MCP URL, and compact API summary.
 */
export function ArtificialAnalysisLiveTab({ active }: { active: boolean }) {
  const desktopBridge = getDesktopBridge();
  if (desktopBridge) {
    return <NativeArtificialAnalysisView bridge={desktopBridge} active={active} />;
  }
  return <WebFallbackArtificialAnalysisView />;
}

function NativeArtificialAnalysisView({ bridge, active }: { bridge: DesktopBridge; active: boolean }) {
  const [viewState, setViewState] = useState<DesktopBrowserViewState | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [occluded, setOccluded] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<DesktopBrowserViewState | null>(null);
  viewRef.current = viewState;
  const visibleRef = useRef(false);
  const hasView = viewState !== null;

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = bridge.browser.onState((state) => {
      if (state.id !== AA_VIEW_ID) return;
      setViewState(state);
    });
    void bridge.browser
      .getState(AA_VIEW_ID)
      .then((state) => {
        if (cancelled || !state) return;
        setViewState(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge]);

  useEffect(
    () => () => {
      visibleRef.current = false;
      void bridge.browser.setVisible(AA_VIEW_ID, false).catch(() => {});
    },
    [bridge],
  );

  useOverlayOcclusion(hasView && active, setOccluded);

  const launchView = useCallback(() => {
    setHint(null);
    void bridge.browser
      .ensure({ id: AA_VIEW_ID, url: AA_LEADERBOARD_URL, viewportMode: "desktop" })
      .then((state) => {
        if (state) setViewState(state);
        else setHint("Unable to open the native browser view for Artificial Analysis.");
      })
      .catch((e: unknown) => setHint(errText(e)));
  }, [bridge]);

  const syncBounds = useCallback(() => {
    if (!viewRef.current) return;
    if (!active) {
      if (visibleRef.current) {
        visibleRef.current = false;
        void bridge.browser.setVisible(AA_VIEW_ID, false).catch(() => {});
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
    void bridge.browser.setBounds(AA_VIEW_ID, bounds).catch(() => {});
    const shouldShow = bounds !== null && !occluded;
    if (shouldShow !== visibleRef.current) {
      visibleRef.current = shouldShow;
      void bridge.browser.setVisible(AA_VIEW_ID, shouldShow).catch(() => {});
    }
  }, [bridge, active, occluded]);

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
        .navigate(AA_VIEW_ID, input)
        .then((state) => {
          if (state) setViewState(state);
        })
        .catch((e: unknown) => setHint(errText(e)));
    },
    [bridge],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] px-3 py-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={!viewState?.canGoBack}
          onClick={() => navigate({ back: true })}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={!viewState?.canGoForward}
          onClick={() => navigate({ forward: true })}
        >
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Reload"
          disabled={!viewState}
          onClick={() => navigate({ reload: true })}
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <div className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-1 font-mono text-[11px] text-[var(--muted-foreground)]">
          {viewState?.url || AA_LEADERBOARD_URL}
        </div>
        <Badge variant="success">Desktop WebContentsView</Badge>
        <Button variant="secondary" size="sm" onClick={() => void openExternalUrl(viewState?.url || AA_LEADERBOARD_URL)}>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          Open external
        </Button>
      </div>

      {hint ? (
        <div className="px-3 pt-2">
          <Alert variant="warning">{hint}</Alert>
        </div>
      ) : null}

      <div ref={slotRef} className="relative flex min-h-[420px] flex-1 flex-col">
        {!viewState ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Card className="max-w-lg space-y-4 p-5">
              <div className="flex items-start gap-3">
                <Globe className="mt-0.5 h-5 w-5 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">Live Artificial Analysis Leaderboard</h3>
                  <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                    Running inside the Noodlecup desktop shell. Launch the live leaderboard in a native{" "}
                    <code className="font-mono text-[11px]">WebContentsView</code> tab — it bypasses{" "}
                    <code className="font-mono text-[11px]">X-Frame-Options: SAMEORIGIN</code> cleanly without using a
                    blocked iframe.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="default" size="md" onClick={launchView}>
                  <Globe className="h-4 w-4" aria-hidden />
                  Open live leaderboard
                </Button>
                <Button variant="outline" size="md" onClick={() => void openExternalUrl(AA_LEADERBOARD_URL)}>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  Open in browser
                </Button>
              </div>
              <McpReferenceRow />
            </Card>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function WebFallbackArtificialAnalysisView() {
  const { sources, data, recommendations, nowMs, setKeyDialogOpen } = useBenchmarks();
  const modelCount = data?.models.length ?? 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <Alert variant="warning">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div className="space-y-1">
            <div className="font-medium text-[var(--foreground)]">
              Direct iframe embedding is blocked by Artificial Analysis
            </div>
            <p className="text-xs leading-relaxed">
              <code className="font-mono text-[11px]">artificialanalysis.ai</code> responds with{" "}
              <code className="font-mono text-[11px]">X-Frame-Options: SAMEORIGIN</code> and{" "}
              <code className="font-mono text-[11px]">Content-Security-Policy: frame-ancestors &apos;self&apos; https://us.posthog.com</code>.
              Rather than showing a blank blocked frame, use the external links below — or open Noodlecup Desktop to
              view it inside a native <code className="font-mono text-[11px]">WebContentsView</code> tab.
            </p>
          </div>
        </Alert>

        <Card className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Open Artificial Analysis</h3>
              <p className="text-xs text-[var(--muted-foreground)]">
                Launch the live site in a new tab or inspect the official API documentation.
              </p>
            </div>
            <Badge variant="outline">Web Mode</Badge>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="default" size="md" onClick={() => void openExternalUrl(AA_LEADERBOARD_URL)}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              Model Leaderboards
            </Button>
            <Button variant="secondary" size="md" onClick={() => void openExternalUrl(AA_MODELS_URL)}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              Models Explorer
            </Button>
            <Button variant="outline" size="md" onClick={() => void openExternalUrl(AA_DOCS_URL)}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              API Docs
            </Button>
          </div>
          <McpReferenceRow />
        </Card>

        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--foreground)]">Compact Live API Summary</h3>
              <p className="text-xs text-[var(--muted-foreground)]">
                {modelCount > 0
                  ? `${modelCount} live model${modelCount === 1 ? "" : "s"} fetched from configured sources.`
                  : "No live models loaded yet."}
              </p>
            </div>
            <Button variant="outline" size="xs" onClick={() => setKeyDialogOpen(true)}>
              API Key
            </Button>
          </div>

          {sources.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {sources.map((src) => (
                <div
                  key={src.source}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[var(--foreground)]">{benchmarkSourceLabel(src.source)}</span>
                    <Badge variant={src.ok ? "success" : src.requiresKey && !src.keyConfigured ? "warning" : "destructive"}>
                      {src.ok ? `${src.modelCount} models` : src.requiresKey && !src.keyConfigured ? "No key" : "Error"}
                    </Badge>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
                    Updated {formatBenchmarkAge(src.fetchedAt, nowMs)}
                    {src.error ? ` · ${src.error}` : ""}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {recommendations.length > 0 ? (
            <div className="divide-y divide-[var(--border-hairline)] rounded-md border border-[var(--border-hairline)]">
              {recommendations.map((rec) => (
                <div key={rec.taskKind} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-medium text-[var(--foreground)]">{rec.modelName}</span>
                    <span className="ml-2 text-[var(--subtle-foreground)]">{rec.metricLabel}</span>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--foreground)]">
                    {rec.taskKind === "budget"
                      ? formatBenchmarkUsdPer1m(rec.metricValue)
                      : rec.taskKind === "long_context"
                        ? formatBenchmarkTokens(rec.metricValue)
                        : formatBenchmarkNumber(rec.metricValue)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--subtle-foreground)]">
              No ranked metrics available yet. Add an Artificial Analysis key for Intelligence, Coding, and Speed scores.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}

function McpReferenceRow() {
  return (
    <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[var(--foreground)]">
            Official Remote MCP Server (opt-in reference only — not auto-attached)
          </div>
          <code className="block truncate font-mono text-[11px] text-[var(--muted-foreground)]">{AA_MCP_URL}</code>
        </div>
        <CopyButton text={AA_MCP_URL} label="Copy MCP URL" showLabel />
      </div>
    </div>
  );
}
