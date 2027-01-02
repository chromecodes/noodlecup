import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { AlertTriangle, ArrowDown, ArrowLeftRight, Check, Code2, Info, Loader2, PencilLine, RotateCcw, ShieldAlert, X } from "lucide-react";
import type { ModelRatingRecord, ThreadEventRecord } from "@noodlecup/domain";
import { ratingTurnKey } from "@noodlecup/domain";
import { api } from "../api.js";
import { groupTimelineForDisplay, type DisplayTimelineItem, type TimelineItem } from "../lib/timeline.js";
import {
  coalescePiTranscript,
  countRawEventTypes,
  filterRawEvents,
  formatPiToolArgs,
  formatPiUsageLine,
  formatRawPayload,
  previewLines,
  readRawModePref,
  serializeRawEventsJson,
  writeRawModePref,
} from "../lib/rawEventsInspector.js";
import { resolveThreadScrollTarget } from "../lib/threadScrollTarget.js";
import { analyzeLoop, type LoopAnalysis } from "../lib/loopAnalysis.js";
import { linkifyFileReferences } from "../lib/fileLinks.js";
import { linkifyThreadReferences, splitNoticeThreadLinks } from "../lib/subagents.js";
import {
  DEFAULT_TIMELINE_WINDOW,
  TIMELINE_WINDOW_STEP,
  computePrependScrollTop,
  expandWindowForIndex,
  shouldAutoLoadEarlier,
  sliceTimelineWindow,
} from "../lib/timelineWindow.js";
import { nextHitIndex, prevHitIndex, searchTimeline } from "../lib/timelineSearch.js";
import { cn } from "../lib/cn.js";
import { useSmoothStream } from "../state/useSmoothStream.js";
import { useSpeechSynthesis } from "../state/useSpeechSynthesis.js";
import { FileReferenceText, type OpenFileInPanelHandler, type OpenInAppHandler } from "./FileReferenceLink.js";
import { ProcessLoopBlock } from "./ProcessLoopBlock.js";
import { CopyButton } from "./CopyButton.js";
import { MessageActionBar } from "./MessageActionBar.js";
import { TaskRatingControl } from "./TaskRatingControl.js";
import { TimelineSearchBar } from "./TimelineSearchBar.js";
import { TtsPlayer } from "./TtsPlayer.js";
import { LoopAnalysisDialog } from "./LoopAnalysisDialog.js";
import { WorkspaceOverviewPopover } from "./WorkspaceOverviewPopover.js";
import { HtmlArtifactCard } from "./markdown/HtmlArtifactCard.js";
import { MarkdownRenderer } from "./markdown/MarkdownRenderer.js";
import { Alert } from "./ui/alert.js";
import { Button } from "./ui/button.js";

/** Searchable text for one display item (tools fold their steps in). */
function itemSearchText(item: DisplayTimelineItem): string {
  switch (item.kind) {
    case "user":
    case "assistant":
      return item.text;
    case "error":
      return item.message;
    case "permission":
      return `${item.title} ${item.description ?? ""}`;
    case "compaction":
      return `context compaction ${item.status}`;
    case "handoff":
      return `handoff to ${item.profileName}`;
    case "notice":
      return item.text;
    case "process_loop":
      return item.steps
        .map((step) => {
          if (step.kind === "tool") {
            return `${step.name} ${step.input ?? ""} ${step.output ?? ""} ${step.error ?? ""}`;
          }
          if (step.kind === "permission") return `${step.title} ${step.description ?? ""}`;
          return step.text;
        })
        .join("\n");
    case "html_artifact":
      return `${item.title} html artifact`;
  }
}

function AssistantMessage({
  item,
  onAdvance,
  speechSupported,
  speakingKey,
  onSpeakToggle,
  onForkThread,
  onAnalyzeLoop,
  projectId,
  projectRootPath,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenThread,
  onOpenUrl,
  ratingSlot,
}: {
  item: Extract<TimelineItem, { kind: "assistant" }>;
  onAdvance: () => void;
  speechSupported: boolean;
  speakingKey: string | null;
  onSpeakToggle: (key: string, text: string) => void;
  onForkThread?: (upToSeq: number) => void;
  onAnalyzeLoop?: () => void;
  projectId?: string | null;
  projectRootPath?: string | null;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  /** Phase T9 D1: clickable `file:line` references open in an IDE. */
  onOpenFileReference?: OpenInAppHandler;
  /** Clickable `noodlecup-thread://<id>` links navigate directly to subagent threads. */
  onOpenThread?: (threadId: string) => void;
  /** Opens `http(s)` / `//` links inside the right-panel in-app Browser tab. */
  onOpenUrl?: (url: string) => void;
  /** Optional calm rating control mounted on the latest completed assistant turn. */
  ratingSlot?: ReactNode;
}) {
  const { displayed, animating } = useSmoothStream(item.text, item.streaming);
  const renderedText =
    displayed || (item.streaming ? "…" : "");
  const withThreadLinks = onOpenThread ? linkifyThreadReferences(renderedText) : renderedText;
  // Always linkify file references: MarkdownRenderer renders `noodlecup-file:`
  // links as file pills with icons even in read-only scopes (no handlers).
  const markdownText = linkifyFileReferences(withThreadLinks);

  // Follow the reveal as it prints; the callback only pins scroll while the
  // user is near the bottom, so reading earlier output is never hijacked.
  useEffect(() => {
    onAdvance();
  }, [displayed, onAdvance]);

  return (
    <div className="group max-w-full text-[var(--foreground)]">
      <div className="md-body">
        <MarkdownRenderer
          text={markdownText}
          streaming={item.streaming || animating}
          projectId={projectId}
          projectRootPath={projectRootPath}
          {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
          {...(onOpenFileReference ? { onOpenFileReference } : {})}
          {...(onOpenThread ? { onOpenThread } : {})}
          {...(onOpenUrl ? { onOpenUrl } : {})}
        />
      </div>
      {item.streaming || animating ? (
        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-[var(--primary)] align-middle" />
      ) : item.text ? (
        <MessageActionBar
          text={item.text}
          messageKey={item.key}
          upToSeq={item.upToSeq ?? item.seq}
          ratingSlot={ratingSlot}
          speechSupported={speechSupported}
          isSpeaking={speakingKey === item.key}
          onSpeakToggle={onSpeakToggle}
          {...(onForkThread ? { onFork: onForkThread } : {})}
          {...(onAnalyzeLoop ? { onAnalyze: onAnalyzeLoop } : {})}
        />
      ) : null}
    </div>
  );
}

function PermissionCard({
  item,
  onPermission,
  onPermissionAll,
  pendingCount,
}: {
  item: Extract<TimelineItem, { kind: "permission" }>;
  onPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
  onPermissionAll?: (decision: "allow" | "deny") => Promise<void>;
  pendingCount: number;
}) {
  if (item.decision) {
    return (
      <div className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1.5 text-xs text-[var(--readback-foreground)]">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 opacity-65" />
        <span className="min-w-0 flex-1 truncate font-mono">{item.title}</span>
        <span className="inline-flex shrink-0 items-center gap-1 text-[var(--muted-foreground)]">
          {item.decision === "allow" ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
          {item.decision === "allow" ? "allowed" : "denied"}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
        <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {pendingCount > 1 ? (
          <span className="shrink-0 text-[11px] font-normal text-[var(--subtle-foreground)]">
            {pendingCount} pending
          </span>
        ) : null}
      </div>
      {item.description ? <div className="mt-1 text-xs text-[var(--muted-foreground)]">{item.description}</div> : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="default" size="sm" onClick={() => void onPermission(item.requestId, "allow")}>
          <Check className="h-3 w-3" />Allow
        </Button>
        {onPermissionAll ? (
          <Button variant="secondary" size="sm" onClick={() => void onPermissionAll("allow")}>
            <Check className="h-3 w-3" />Accept all
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={() => void onPermission(item.requestId, "deny")}>
          <X className="h-3 w-3" />Deny
        </Button>
      </div>
    </div>
  );
}

function CompactionRow({ item }: { item: Extract<TimelineItem, { kind: "compaction" }> }) {
  if (item.status === "started" || item.status === "in_progress") {
    return (
      <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--muted-foreground)]" role="status">
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <span className="inline-flex items-center gap-1.5">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Compacting context…</span>
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
      </div>
    );
  }
  if (item.status === "completed") {
    return (
      <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--subtle-foreground)]">
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <span className="inline-flex items-center gap-1.5">
          <Check className="h-3 w-3" />
          <span>Context compacted</span>
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
      </div>
    );
  }
  if (item.status === "cancelled") {
    return (
      <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--subtle-foreground)]">
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <span className="inline-flex items-center gap-1.5">
          <span>{item.error ?? "Compaction cancelled"}</span>
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--destructive-text)]" role="status">
      <span className="h-px flex-1 bg-[var(--border-hairline)]" />
      <span className="inline-flex items-center gap-1.5">
        <AlertTriangle className="h-3 w-3" />
        <span>Compaction failed{item.error ? `: ${item.error}` : ""}</span>
      </span>
      <span className="h-px flex-1 bg-[var(--border-hairline)]" />
    </div>
  );
}

function HandoffRow({ item }: { item: Extract<TimelineItem, { kind: "handoff" }> }) {
  return (
    <div className="flex items-center gap-2 px-1 text-[11px] text-[var(--muted-foreground)]">
      <span className="h-px flex-1 bg-[var(--border-hairline)]" />
      <span className="inline-flex items-center gap-1.5">
        <ArrowLeftRight className="h-3 w-3" />
        <span>Switched to {item.profileName} — next message will include a compact handoff summary.</span>
      </span>
      <span className="h-px flex-1 bg-[var(--border-hairline)]" />
    </div>
  );
}

export function Timeline({
  threadId,
  initialLastReadAt = null,
  items,
  rawEvents,
  recordsLength,
  expandThoughts = false,
  isRunning = false,
  onPermission,
  onPermissionAll,
  onForkThread,
  onAskAI,
  onEditUserMessage,
  onRetry,
  openSearchRequest,
  threadTitle,
  projectId,
  projectRootPath,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenThread,
  onOpenUrl,
  threadError,
  hasMoreEarlier = false,
  loadingEarlier = false,
  lazyNotice = null,
  onLoadEarlier,
}: {
  threadId?: string | null;
  /** Thread's `lastReadAt` captured on open BEFORE `markThreadRead` advances it. `null` = already read. */
  initialLastReadAt?: number | null;
  items: TimelineItem[];
  /** Optional raw persisted events enabling the testing Raw / Processed UI toggle. */
  rawEvents?: readonly ThreadEventRecord[];
  recordsLength: number;
  expandThoughts?: boolean;
  isRunning?: boolean;
  onPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
  /** Batch approve/deny all pending permission requests on the thread. */
  onPermissionAll?: (decision: "allow" | "deny") => Promise<void>;
  /** Optional fork wiring (parent passes useWorkspace.forkThread for the active thread). */
  onForkThread?: (upToSeq: number) => void;
  onAskAI?: (prompt: string) => void;
  /** Edit & resend on user messages: loads the text back into the composer. */
  onEditUserMessage?: (text: string) => void;
  /** Retry the failed turn (falls back to re-sending the last user message). */
  onRetry?: () => void;
  /** Increment to open the in-thread search bar (Ctrl+K palette action). */
  openSearchRequest?: number;
  /** Lazy server-backed pagination for long threads (≤3 latest responses or 1 loop). */
  hasMoreEarlier?: boolean;
  loadingEarlier?: boolean;
  lazyNotice?: string | null;
  onLoadEarlier?: () => void | Promise<void>;
  /** Thread name shown in the floating TTS player. */
  threadTitle?: string;
  /** Active project id (verifies file references exist before rendering as links). */
  projectId?: string | null;
  /** Active project root path (resolves `file://` links to relative paths). */
  projectRootPath?: string | null;
  /** Opens clicked file references directly in the right-panel Files tab. */
  onOpenFileInPanel?: OpenFileInPanelHandler;
  /** Phase T9 D1: opens clickable `file:line` references in an IDE. */
  onOpenFileReference?: OpenInAppHandler;
  /** Opens clicked `noodlecup-thread://<id>` links directly in the workspace. */
  onOpenThread?: (threadId: string) => void;
  /** Opens clicked `http(s)` / `//` links in the right-panel in-app Browser tab. */
  onOpenUrl?: (url: string) => void;
  /** Fallback error message from `thread.lastError` when status is `error`. */
  threadError?: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const displayItems = useMemo(() => groupTimelineForDisplay(items), [items]);
  const [windowSize, setWindowSize] = useState(DEFAULT_TIMELINE_WINDOW);
  useEffect(() => {
    setWindowSize(DEFAULT_TIMELINE_WINDOW);
  }, [threadId]);
  const windowed = useMemo(
    () => sliceTimelineWindow(displayItems, windowSize),
    [displayItems, windowSize],
  );
  const visibleItems = windowed.visible;
  const lastItem = displayItems[displayItems.length - 1];
  const latestCompletedAssistantKey = useMemo(() => {
    if (isRunning) return null;
    for (let i = visibleItems.length - 1; i >= 0; i--) {
      const it = visibleItems[i];
      if (it?.kind === "assistant" && !it.streaming && it.text.trim().length > 0) {
        return it.key;
      }
    }
    return null;
  }, [isRunning, visibleItems]);
  const [threadRatings, setThreadRatings] = useState<ModelRatingRecord[]>([]);
  useEffect(() => {
    if (!threadId) {
      setThreadRatings([]);
      return;
    }
    let cancelled = false;
    api
      .threadRatings(threadId)
      .then((res) => { if (!cancelled) setThreadRatings(res.ratings); })
      .catch(() => { if (!cancelled) setThreadRatings([]); });
    return () => { cancelled = true; };
  }, [threadId]);
  const upsertLocalRating = useCallback((turnSeq: number | null, next: ModelRatingRecord | null) => {
    const key = ratingTurnKey(turnSeq);
    setThreadRatings((prev) => {
      const filtered = prev.filter((r) => r.turnKey !== key);
      return next ? [...filtered, next] : filtered;
    });
  }, []);
  const showWaitingLoader =
    isRunning &&
    !(lastItem?.kind === "process_loop" && lastItem.streaming) &&
    !(lastItem?.kind === "assistant" && lastItem.streaming);
  const speech = useSpeechSynthesis();
  const effectiveTitle = threadTitle ?? "Current thread";

  // Auto-start: read a newly completed streaming assistant reply aloud once.
  // Keys are only tracked while actually streaming, so replayed history
  // loaded on refresh is never auto-read.
  const autoReadRef = useRef<{ seen: Set<string>; done: Set<string> }>({ seen: new Set(), done: new Set() });
  useEffect(() => {
    const state = autoReadRef.current;
    let candidate: { key: string; text: string } | null = null;
    for (const item of items) {
      if (item.kind !== "assistant") continue;
      if (item.streaming) state.seen.add(item.key);
      else if (state.seen.has(item.key) && !state.done.has(item.key)) {
        state.done.add(item.key);
        if (item.text.trim().length > 0) candidate = { key: item.key, text: item.text };
      }
    }
    if (candidate && speech.supported && speech.prefs.autoStart) {
      speech.speak(candidate.key, candidate.text, effectiveTitle);
    }
  }, [items, speech.supported, speech.prefs.autoStart, speech.speak, effectiveTitle]);

  const handleSpeakToggle = useCallback(
    (key: string, text: string) => {
      speech.toggle(key, text, effectiveTitle);
    },
    [speech.toggle, effectiveTitle],
  );
  const [analysis, setAnalysis] = useState<LoopAnalysis | null>(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const openLoopAnalysis = useCallback((loop: Extract<DisplayTimelineItem, { kind: "process_loop" }>, assistantText?: string) => {
    setAnalysis(analyzeLoop({
      steps: loop.steps,
      assistantText,
      ...(loop.durationMs !== undefined ? { durationMs: loop.durationMs } : {}),
      ...(loop.startedAt !== undefined ? { startedAt: loop.startedAt } : {}),
      ...(loop.endedAt !== undefined ? { endedAt: loop.endedAt } : {}),
    }));
    setAnalysisOpen(true);
  }, []);

  // Only pin to the bottom when the user is already near it, so scrolling up
  // to read earlier output is never hijacked by streaming updates.
  const initialScrollDoneForRef = useRef<string | null>(null);
  const pendingPermissionCount = useMemo(
    () => displayItems.filter((i) => i.kind === "permission" && !i.decision).length,
    [displayItems],
  );

  // Smart initial scroll once per opened thread (read → bottom, unread → first
  // unread response, working → bottom live working line).
  useEffect(() => {
    const key = threadId ?? "__none__";
    if (initialScrollDoneForRef.current === key) return;
    if (displayItems.length === 0) return;
    const el = scrollRef.current;
    if (!el) return;
    initialScrollDoneForRef.current = key;
    const target = resolveThreadScrollTarget({
      isRunning,
      lastReadAtAtOpen: initialLastReadAt,
      items: displayItems,
    });
    if (target.kind === "item") {
      const node = el.querySelector(`[data-item-key="${CSS.escape(target.itemKey)}"]`);
      if (node) {
        node.scrollIntoView({ behavior: "auto", block: "start" });
        return;
      }
    }
    el.scrollTop = el.scrollHeight;
  }, [threadId, initialLastReadAt, isRunning, displayItems]);

  const scrollIfNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    if (initialScrollDoneForRef.current !== (threadId ?? "__none__")) return;
    scrollIfNearBottom();
  }, [threadId, items.length, recordsLength, showWaitingLoader, scrollIfNearBottom]);

  // --- In-thread search (blueprint §4.4.1): Ctrl/Cmd+F opens, Escape closes ---
  const [searchOpen, setSearchOpen] = useState(false);
  const [rawMode, setRawMode] = useState<boolean>(() => readRawModePref());
  const [rawTypeFilter, setRawTypeFilter] = useState<string>("all");
  const [expandedJsonKeys, setExpandedJsonKeys] = useState<ReadonlySet<string>>(new Set());
  const [expandedResultKeys, setExpandedResultKeys] = useState<ReadonlySet<string>>(new Set());
  const toggleRawMode = useCallback(() => {
    setRawMode((prev) => {
      const next = !prev;
      writeRawModePref(next);
      return next;
    });
  }, []);
  const toggleKeyIn = (
    setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
    key: string,
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const rawTypeCounts = useMemo(
    () => (rawMode && rawEvents ? countRawEventTypes(rawEvents) : []),
    [rawMode, rawEvents],
  );
  const visibleRawEvents = useMemo(
    () => (rawMode && rawEvents ? filterRawEvents(rawEvents, rawTypeFilter) : []),
    [rawMode, rawEvents, rawTypeFilter],
  );
  const piEntries = useMemo(
    () => (rawMode ? coalescePiTranscript(visibleRawEvents) : []),
    [rawMode, visibleRawEvents],
  );
  const rawCopyJson = useMemo(
    () => (rawMode && visibleRawEvents.length > 0 ? serializeRawEventsJson(visibleRawEvents) : ""),
    [rawMode, visibleRawEvents],
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [searchActive, setSearchActive] = useState(-1);
  const searchTargets = useMemo(
    () => displayItems.map((item) => ({ itemKey: item.key, text: itemSearchText(item) })),
    [displayItems],
  );
  const searchTargetsRef = useRef(searchTargets);
  searchTargetsRef.current = searchTargets;
  const searchHits = useMemo(() => searchTimeline(searchTargets, searchQuery), [searchTargets, searchQuery]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (e.key === "Escape") setSearchOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Closing the bar always resets the query + selection.
  useEffect(() => {
    if (!searchOpen) {
      setSearchQuery("");
      setSearchActive(-1);
    }
  }, [searchOpen]);

  // Command-palette / external open requests.
  useEffect(() => {
    if (openSearchRequest !== undefined && openSearchRequest > 0) setSearchOpen(true);
  }, [openSearchRequest]);

  // A new query selects the first hit.
  useEffect(() => {
    const hits = searchTimeline(searchTargetsRef.current, searchQuery);
    setSearchActive(hits.length > 0 ? 0 : -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  // Smooth-scroll the active hit into view (only on navigation/query changes).
  useEffect(() => {
    if (!searchOpen || searchActive < 0) return;
    const hit = searchTimeline(searchTargetsRef.current, searchQuery)[searchActive];
    if (!hit) return;
    const hitIdx = displayItems.findIndex((d) => d.key === hit.itemKey);
    if (hitIdx >= 0 && displayItems.length - hitIdx > windowSize) {
      setWindowSize((cur) => expandWindowForIndex(displayItems.length, cur, hitIdx));
      return;
    }
    const el = scrollRef.current?.querySelector(`[data-item-key="${CSS.escape(hit.itemKey)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [searchOpen, searchActive, searchQuery, displayItems, windowSize]);

  const activeHitKey = searchActive >= 0 && searchActive < searchHits.length ? searchHits[searchActive]!.itemKey : null;

  // --- Floating Jump-to-Bottom button + scroll-driven history loading ---
  const [showJump, setShowJump] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const loadingEarlierRef = useRef(false);
  loadingEarlierRef.current = loadingEarlier;
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number; itemCount: number } | null>(null);

  useEffect(() => {
    prependAnchorRef.current = null;
  }, [threadId]);

  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    if (visibleItems.length === anchor.itemCount && el.scrollHeight === anchor.scrollHeight) return;
    el.scrollTop = computePrependScrollTop({
      prevScrollHeight: anchor.scrollHeight,
      prevScrollTop: anchor.scrollTop,
      nextScrollHeight: el.scrollHeight,
    });
    prependAnchorRef.current = null;
  }, [visibleItems.length, recordsLength]);

  const maybeLoadEarlier = useCallback((allowNonOverflow: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    const action = shouldAutoLoadEarlier({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      initialScrollDone: initialScrollDoneForRef.current === (threadId ?? "__none__"),
      loadingEarlier: loadingEarlierRef.current,
      hasHiddenLocal: windowed.hiddenCount > 0,
      hasMoreServer: hasMoreEarlier && Boolean(onLoadEarlier),
      allowNonOverflow,
    });
    if (!action) return;
    prependAnchorRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      itemCount: visibleItems.length,
    };
    if (action === "local") {
      setWindowSize((cur) => cur + TIMELINE_WINDOW_STEP);
      return;
    }
    if (onLoadEarlier) {
      loadingEarlierRef.current = true;
      void Promise.resolve(onLoadEarlier()).finally(() => {
        loadingEarlierRef.current = false;
      });
    }
  }, [threadId, windowed.hiddenCount, hasMoreEarlier, onLoadEarlier, visibleItems.length]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distance < 24);
    setShowJump(distance > 160);
    maybeLoadEarlier(false);
  }, [maybeLoadEarlier]);

  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) maybeLoadEarlier(true);
  }, [maybeLoadEarlier]);
  const scrollToBottom = useCallback(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, []);

  // Retry appears when the visible turn ended in error and nothing is running.
  const showRetry = !isRunning && lastItem?.kind === "error" && onRetry !== undefined;
  const loadedTurnCount = useMemo(
    () => items.reduce((n, item) => n + (item.kind === "user" ? 1 : 0), 0),
    [items],
  );
  const loadedMessageCount = useMemo(
    () => items.reduce((n, item) => n + (item.kind === "user" || item.kind === "assistant" ? 1 : 0), 0),
    [items],
  );

  return (
    <>
      {searchOpen ? (
        <TimelineSearchBar
          query={searchQuery}
          onQueryChange={setSearchQuery}
          hitCount={searchHits.length}
          activeIndex={searchActive}
          onPrev={() => setSearchActive((i) => prevHitIndex(i, searchHits.length))}
          onNext={() => setSearchActive((i) => nextHitIndex(i, searchHits.length))}
          onClose={() => setSearchOpen(false)}
        />
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="pointer-events-none absolute top-2.5 right-4 z-10 flex items-center gap-1.5">
          <WorkspaceOverviewPopover
            threadId={threadId ?? null}
            isRunning={Boolean(isRunning)}
            threadError={threadError ?? null}
            loadedTurnCount={threadId ? loadedTurnCount : null}
            loadedMessageCount={threadId ? loadedMessageCount : null}
            {...(onOpenThread ? { onOpenThread } : {})}
            {...(onOpenUrl ? { onOpenUrl } : {})}
          />
          {rawEvents ? (
            <button
              type="button"
              aria-pressed={rawMode}
              onClick={toggleRawMode}
              title={
                rawMode
                  ? "Turn thread UI processing back on (render formatted view)"
                  : "Switch to linear Pi-style transcript view"
              }
              className={cn(
                "pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium backdrop-blur-sm transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                rawMode
                  ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <Code2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{rawMode ? "UI: Pi View" : "Pi View"}</span>
            </button>
          ) : null}
        </div>
        <div ref={scrollRef} onScroll={handleScroll} onWheel={handleWheel} className="flex-1 overflow-y-auto px-4 py-6">
          <div className={cn("mx-auto space-y-3.5 nc-workbench-font", rawMode && rawEvents ? "max-w-5xl" : "max-w-3xl")}>
            {rawMode && rawEvents ? (
              <div className="space-y-3 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setRawTypeFilter("all")}
                      aria-pressed={rawTypeFilter === "all"}
                      className={cn(
                        "cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition",
                        rawTypeFilter === "all"
                          ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                          : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                      )}
                    >
                      all ({rawEvents.length})
                    </button>
                    {rawTypeCounts.map(({ type, count }) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setRawTypeFilter(type)}
                        aria-pressed={rawTypeFilter === type}
                        className={cn(
                          "cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition",
                          rawTypeFilter === type
                            ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                            : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                        )}
                      >
                        {type} ({count})
                      </button>
                    ))}
                  </div>
                  {rawCopyJson ? <CopyButton text={rawCopyJson} label="Copy JSON" showLabel /> : null}
                </div>
                {loadingEarlier ? (
                  <div className="flex items-center justify-center gap-1.5 py-1 text-[11px] text-[var(--subtle-foreground)]" aria-live="polite">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>Loading earlier raw events…</span>
                  </div>
                ) : hasMoreEarlier && lazyNotice ? (
                  <div className="text-center text-[11px] text-[var(--subtle-foreground)]">{lazyNotice}</div>
                ) : null}
                {piEntries.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--subtle-foreground)]">
                    No events loaded for this filter.
                  </div>
                ) : (
                  <div className="space-y-2.5 font-mono text-[12px] leading-relaxed">
                    {piEntries.map((entry) => {
                      const jsonOpen = expandedJsonKeys.has(entry.key);
                      const resultOpen = expandedResultKeys.has(entry.key);
                      const p = entry.payload;
                      const jsonToggle = (
                        <button
                          type="button"
                          onClick={() => toggleKeyIn(setExpandedJsonKeys, entry.key)}
                          className="ml-auto shrink-0 cursor-pointer rounded border border-transparent px-1 py-0 text-[10px] text-[var(--subtle-foreground)] opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 [@media(hover:none)]:opacity-100 hover:border-[var(--border)] hover:text-[var(--foreground)] focus-visible:opacity-100"
                          title="Inspect raw event JSON"
                          aria-expanded={jsonOpen}
                        >
                          {jsonOpen ? "{×}" : "{}"}
                        </button>
                      );
                      const seqTag = (
                        <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">
                          {entry.mergedCount > 1 ? `#${entry.seq}–${entry.endSeq}` : `#${entry.seq}`}
                        </span>
                      );

                      let body: React.ReactNode;
                      if (entry.type === "user_message") {
                        body = (
                          <div className="rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] px-3 py-2">
                            <div className="mb-1 flex items-center gap-2 text-[10.5px] text-[var(--muted-foreground)]">
                              <span className="font-semibold text-[var(--foreground)]">› you</span>
                              {seqTag}
                              {jsonToggle}
                            </div>
                            <div className="whitespace-pre-wrap break-words text-[var(--foreground)]">{entry.text}</div>
                          </div>
                        );
                      } else if (entry.type === "thinking") {
                        body = (
                          <div className="border-l-2 border-[var(--border)] pl-3 text-[11.5px] text-[var(--subtle-foreground)]">
                            <div className="mb-0.5 flex items-center gap-2 text-[10px]">
                              <span className="italic">thinking</span>
                              {seqTag}
                              {jsonToggle}
                            </div>
                            <div className="whitespace-pre-wrap break-words italic">{entry.text}</div>
                          </div>
                        );
                      } else if (entry.type === "assistant_message" || entry.type === "assistant_delta") {
                        body = (
                          <div className="px-1 py-0.5">
                            <div className="mb-0.5 flex items-center gap-2 text-[10px] text-[var(--subtle-foreground)]">
                              <span className="font-medium text-[var(--muted-foreground)]">assistant</span>
                              {entry.mergedCount > 1 ? <span>({entry.mergedCount} chunks)</span> : null}
                              {seqTag}
                              {jsonToggle}
                            </div>
                            <div className="whitespace-pre-wrap break-words text-[var(--foreground)]">{entry.text}</div>
                          </div>
                        );
                      } else if (entry.type === "tool_call") {
                        const toolName = typeof p?.name === "string" ? p.name : "tool";
                        const argsText = formatPiToolArgs(p?.input);
                        body = (
                          <div className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-[11.5px]">
                            <span className="shrink-0 font-semibold text-[var(--primary)]">{toolName}</span>
                            {argsText ? (
                              <span className="min-w-0 flex-1 truncate text-[var(--muted-foreground)]" title={argsText}>
                                {argsText}
                              </span>
                            ) : (
                              <span className="flex-1" />
                            )}
                            {seqTag}
                            {jsonToggle}
                          </div>
                        );
                      } else if (entry.type === "tool_result") {
                        const isError = p?.isError === true || typeof p?.error === "string";
                        const outText =
                          typeof p?.error === "string"
                            ? p.error
                            : typeof p?.output === "string"
                              ? p.output
                              : p?.output !== undefined
                                ? JSON.stringify(p.output, null, 2)
                                : "";
                        const preview = resultOpen ? { shown: outText, hiddenLines: 0 } : previewLines(outText, 18);
                        body = (
                          <div className="ml-3 border-l-2 border-[var(--border-hairline)] pl-3">
                            <div className="mb-0.5 flex items-center gap-2 text-[10px]">
                              <span className={isError ? "text-[var(--destructive-text)]" : "text-[var(--subtle-foreground)]"}>
                                {isError ? "error output" : "output"}
                                {typeof p?.name === "string" ? ` · ${p.name}` : ""}
                              </span>
                              {seqTag}
                              {jsonToggle}
                            </div>
                            {outText ? (
                              <pre
                                className={cn(
                                  "overflow-x-auto whitespace-pre-wrap break-words text-[11px]",
                                  isError ? "text-[var(--destructive-text)]" : "text-[var(--muted-foreground)]",
                                )}
                              >
                                {preview.shown}
                              </pre>
                            ) : (
                              <span className="text-[11px] text-[var(--subtle-foreground)]">(empty)</span>
                            )}
                            {preview.hiddenLines > 0 || (resultOpen && outText.split("\n").length > 18) ? (
                              <button
                                type="button"
                                onClick={() => toggleKeyIn(setExpandedResultKeys, entry.key)}
                                className="mt-0.5 cursor-pointer text-[10.5px] text-[var(--file-accent)] hover:underline"
                              >
                                {resultOpen ? "Collapse output" : `… ${preview.hiddenLines} more lines`}
                              </button>
                            ) : null}
                          </div>
                        );
                      } else if (entry.type === "error") {
                        body = (
                          <div className="flex items-start gap-2 rounded-md border border-[var(--destructive)] bg-[var(--surface-raised)] px-3 py-1.5 text-[11.5px] text-[var(--destructive-text)]">
                            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                              error: {entry.text || entry.rawPayloadJson}
                            </span>
                            {seqTag}
                            {jsonToggle}
                          </div>
                        );
                      } else if (entry.type === "usage") {
                        body = (
                          <div className="flex items-center gap-2 px-1 text-[10.5px] text-[var(--subtle-foreground)]">
                            <span>{formatPiUsageLine(p)}</span>
                            {seqTag}
                            {jsonToggle}
                          </div>
                        );
                      } else {
                        body = (
                          <div className="flex items-center gap-2 px-1 text-[10.5px] text-[var(--subtle-foreground)]">
                            <span className="rounded bg-[var(--surface-recessed)] px-1.5 py-0.5 text-[var(--muted-foreground)]">
                              {entry.type}
                            </span>
                            <span className="min-w-0 flex-1 truncate">
                              {entry.text ||
                                (typeof p?.status === "string"
                                  ? p.status
                                  : typeof p?.profileName === "string"
                                    ? p.profileName
                                    : "")}
                            </span>
                            {seqTag}
                            {jsonToggle}
                          </div>
                        );
                      }

                      return (
                        <div key={entry.key} className="group space-y-1">
                          {body}
                          {jsonOpen ? (
                            <pre className="max-h-72 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2 text-[10.5px] text-[var(--muted-foreground)]">
                              {formatRawPayload(entry.rawPayloadJson).formatted}
                            </pre>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <>
            {items.length === 0 ? (
              <div className="py-12 text-center text-sm text-[var(--subtle-foreground)]">
                No messages yet. Send the first prompt below.
              </div>
            ) : null}
            {loadingEarlier ? (
              <div className="flex items-center justify-center gap-1.5 pb-2 text-[11px] text-[var(--subtle-foreground)]" aria-live="polite">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Loading earlier history…</span>
              </div>
            ) : hasMoreEarlier && lazyNotice ? (
              <div className="pb-2 text-center text-[11px] text-[var(--subtle-foreground)]" aria-live="polite">
                {lazyNotice}
              </div>
            ) : null}
            {visibleItems.map((item, idx) => {
              const highlighted = activeHitKey !== null && activeHitKey === item.key;
              return (
                <div
                  key={item.key}
                  data-item-key={item.key}
                  className={cn(highlighted && "rounded-lg ring-1 ring-[var(--ring)]")}
                >
                  {(() => {
                    switch (item.kind) {
                      case "process_loop": {
                        const next = visibleItems[idx + 1];
                        return (
                          <ProcessLoopBlock
                            item={item}
                            onAnalyze={() => openLoopAnalysis(item, next?.kind === "assistant" ? next.text : undefined)}
                            {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
                            {...(onOpenFileReference ? { onOpenFileReference } : {})}
                          />
                        );
                      }
                      case "user":
                        return (
                          <div className="group flex flex-col items-end gap-1">
                            <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl border border-[var(--border-hairline)] bg-[var(--secondary)] px-4 py-2 text-[14px] leading-relaxed text-[var(--foreground)]">
                              <FileReferenceText
                                text={item.text}
                                {...(onOpenFileInPanel ? { onOpenFile: onOpenFileInPanel } : {})}
                                {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})}
                              />
                            </div>
                            <div className="flex shrink-0 items-center gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                              <CopyButton text={item.text} label="Copy message" />
                              {onEditUserMessage ? (
                                <button
                                  type="button"
                                  title="Edit & resend"
                                  aria-label="Edit and resend this message"
                                  className="inline-flex cursor-pointer items-center justify-center rounded-md border border-[var(--border-hairline)] p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                                  onClick={() => onEditUserMessage(item.text)}
                                >
                                  <PencilLine className="h-3 w-3" />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      case "assistant": {
                        const prev = visibleItems[idx - 1];
                        const prevLoop = prev?.kind === "process_loop" ? prev : undefined;
                        const turnSeq = item.upToSeq ?? item.seq ?? null;
                        const existingTurnRating = threadRatings.find((r) => r.turnKey === ratingTurnKey(turnSeq)) ?? null;
                        const showRating = Boolean(threadId) && !isRunning && item.key === latestCompletedAssistantKey;
                        return (
                          <AssistantMessage
                            item={item}
                            onAdvance={scrollIfNearBottom}
                            speechSupported={speech.supported}
                            speakingKey={speech.activeKey}
                            onSpeakToggle={handleSpeakToggle}
                            {...(onForkThread ? { onForkThread } : {})}
                            {...(prevLoop ? { onAnalyzeLoop: () => openLoopAnalysis(prevLoop, item.text) } : {})}
                            projectId={projectId}
                            projectRootPath={projectRootPath}
                            {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
                            {...(onOpenFileReference ? { onOpenFileReference } : {})}
                            {...(onOpenThread ? { onOpenThread } : {})}
                            {...(onOpenUrl ? { onOpenUrl } : {})}
                            {...(showRating && threadId
                              ? {
                                  ratingSlot: (
                                    <TaskRatingControl
                                      threadId={threadId}
                                      turnSeq={turnSeq}
                                      initialRating={existingTurnRating}
                                      onChange={(next) => upsertLocalRating(turnSeq, next)}
                                    />
                                  ),
                                }
                              : {})}
                          />
                        );
                      }
                      case "html_artifact":
                        // Phase T9.1: sandboxed artifact preview (no allow-same-origin).
                        return (
                          <HtmlArtifactCard
                            artifactId={item.artifactId}
                            title={item.title}
                            previewUrl={item.previewUrl}
                            {...(item.heightPx !== undefined ? { heightPx: item.heightPx } : {})}
                          />
                        );
                      case "permission":
                        // Only pending/undecided cards land here; decided ones live in loops.
                        return (
                          <PermissionCard
                            item={item}
                            onPermission={onPermission}
                            {...(onPermissionAll ? { onPermissionAll } : {})}
                            pendingCount={pendingPermissionCount}
                          />
                        );
                      case "error":
                        return (
                          <Alert variant="destructive" className="text-sm">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <span>
                              <FileReferenceText
                                text={item.message}
                                {...(onOpenFileInPanel ? { onOpenFile: onOpenFileInPanel } : {})}
                                {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})}
                              />
                            </span>
                          </Alert>
                        );
                      case "compaction":
                        return <CompactionRow item={item} />;
                      case "handoff":
                        return <HandoffRow item={item} />;
                      case "notice":
                        return (
                          <div className="flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-xs text-[var(--muted-foreground)]">
                            {item.status === "error" ? (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--destructive-text)]" aria-hidden />
                            ) : (
                              <Info className="h-3.5 w-3.5 shrink-0" aria-hidden />
                            )}
                            <span>
                              {splitNoticeThreadLinks(item.text).map((seg, i) =>
                                seg.kind === "thread_link" && onOpenThread ? (
                                  <button
                                    key={`${item.key}-l${i}`}
                                    type="button"
                                    onClick={() => onOpenThread(seg.threadId)}
                                    className="cursor-pointer underline decoration-[var(--border)] underline-offset-2 transition hover:text-[var(--foreground)]"
                                  >
                                    {seg.label}
                                  </button>
                                ) : (
                                  <span key={`${item.key}-t${i}`}>
                                    {seg.kind === "thread_link" ? seg.label : seg.text}
                                  </span>
                                ),
                              )}
                            </span>
                          </div>
                        );
                    }
                  })()}
                </div>
              );
            })}
            {threadError && !visibleItems.some((it) => it.kind === "error" && it.message === threadError) ? (
              <Alert variant="destructive" className="text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <FileReferenceText
                    text={threadError}
                    {...(onOpenFileInPanel ? { onOpenFile: onOpenFileInPanel } : {})}
                    {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})}
                  />
                </span>
              </Alert>
            ) : null}
            {showRetry ? (
              <div className="flex justify-center pt-1">
                <Button variant="secondary" size="sm" onClick={() => onRetry?.()}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Retry last turn</span>
                </Button>
              </div>
            ) : null}
            {showWaitingLoader ? (
              <div className="flex items-center gap-2 px-1.5 py-1 text-xs" role="status" aria-live="polite">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--muted-foreground)]" />
                <span className="nc-shimmer-text font-medium">Working…</span>
              </div>
            ) : null}
            <LoopAnalysisDialog open={analysisOpen} onOpenChange={setAnalysisOpen} analysis={analysis} {...(onAskAI ? { onAskAI } : {})} />
              </>
            )}
          </div>
        </div>
        {showJump ? (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-4 right-6 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--popover)] px-3 py-1.5 text-[11px] font-medium text-[var(--foreground)] shadow-lg transition hover:bg-[var(--state-hover)]"
            aria-label="Jump to bottom"
          >
            {isRunning && !atBottom ? (
              <>
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--primary)]" aria-hidden />
                <span>New output</span>
              </>
            ) : (
              <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            )}
          </button>
        ) : null}
      </div>
      {speech.activeKey !== null || speech.error !== null ? <TtsPlayer speech={speech} /> : null}
    </>
  );
}
