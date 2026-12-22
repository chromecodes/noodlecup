import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeftRight, Check, Loader2, ShieldAlert, X } from "lucide-react";
import { groupTimelineForDisplay, type DisplayTimelineItem, type TimelineItem } from "../lib/timeline.js";
import { analyzeLoop, type LoopAnalysis } from "../lib/loopAnalysis.js";
import { useSmoothStream } from "../state/useSmoothStream.js";
import { useSpeechSynthesis } from "../state/useSpeechSynthesis.js";
import { ProcessLoopBlock } from "./ProcessLoopBlock.js";
import { CopyButton } from "./CopyButton.js";
import { MessageActionBar } from "./MessageActionBar.js";
import { TtsPlayer } from "./TtsPlayer.js";
import { LoopAnalysisDialog } from "./LoopAnalysisDialog.js";
import { MarkdownRenderer } from "./markdown/MarkdownRenderer.js";
import { Alert } from "./ui/alert.js";
import { Button } from "./ui/button.js";

function AssistantMessage({
  item,
  onAdvance,
  speechSupported,
  speakingKey,
  onSpeakToggle,
  onForkThread,
  onAnalyzeLoop,
}: {
  item: Extract<TimelineItem, { kind: "assistant" }>;
  onAdvance: () => void;
  speechSupported: boolean;
  speakingKey: string | null;
  onSpeakToggle: (key: string, text: string) => void;
  onForkThread?: (upToSeq: number) => void;
  onAnalyzeLoop?: () => void;
}) {
  const { displayed, animating } = useSmoothStream(item.text, item.streaming);

  // Follow the reveal as it prints; the callback only pins scroll while the
  // user is near the bottom, so reading earlier output is never hijacked.
  useEffect(() => {
    onAdvance();
  }, [displayed, onAdvance]);

  return (
    <div className="group max-w-full text-[var(--foreground)]">
      <div className="md-body">
        <MarkdownRenderer text={displayed || (item.streaming ? "…" : "")} streaming={item.streaming || animating} />
      </div>
      {item.streaming || animating ? (
        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-[var(--primary)] align-middle" />
      ) : item.text ? (
        <MessageActionBar
          text={item.text}
          messageKey={item.key}
          upToSeq={item.upToSeq ?? item.seq}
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
}: {
  item: Extract<TimelineItem, { kind: "permission" }>;
  onPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
}) {
  if (item.decision) {
    return (
      <div className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1.5 text-xs text-[var(--readback-foreground)]">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 opacity-65" />
        <span className="min-w-0 flex-1 truncate font-mono">{item.title}</span>
        <span className={`inline-flex shrink-0 items-center gap-1 ${item.decision === "allow" ? "text-[var(--success)]" : "text-[var(--destructive-text)]"}`}>
          {item.decision === "allow" ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
          {item.decision === "allow" ? "allowed" : "denied"}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-[var(--radius)] border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-sm font-medium text-[var(--warning-text)]">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>{item.title}</span>
      </div>
      {item.description ? <div className="mt-1 text-xs text-[var(--muted-foreground)]">{item.description}</div> : null}
      <div className="mt-2.5 flex gap-2">
        <Button variant="success" size="sm" onClick={() => void onPermission(item.requestId, "allow")}>
          <Check className="h-3 w-3" />Allow
        </Button>
        <Button variant="destructiveSolid" size="sm" onClick={() => void onPermission(item.requestId, "deny")}>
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
  items,
  recordsLength,
  expandThoughts = false,
  isRunning = false,
  onPermission,
  onForkThread,
  onAskAI,
  threadTitle,
}: {
  items: TimelineItem[];
  recordsLength: number;
  expandThoughts?: boolean;
  isRunning?: boolean;
  onPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
  /** Optional fork wiring (parent passes useWorkspace.forkThread for the active thread). */
  onForkThread?: (upToSeq: number) => void;
  onAskAI?: (prompt: string) => void;
  /** Thread name shown in the floating TTS player. */
  threadTitle?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const displayItems = useMemo(() => groupTimelineForDisplay(items), [items]);
  const lastItem = displayItems[displayItems.length - 1];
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
  const scrollIfNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    scrollIfNearBottom();
  }, [items.length, recordsLength, showWaitingLoader, scrollIfNearBottom]);

  return (
    <>
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-3.5 nc-workbench-font">
          {items.length === 0 ? (
            <div className="py-12 text-center text-sm text-[var(--subtle-foreground)]">
              No messages yet. Send the first prompt below.
            </div>
          ) : null}
          {displayItems.map((item, idx) => {
            switch (item.kind) {
              case "process_loop": {
                const next = displayItems[idx + 1];
                return (
                  <ProcessLoopBlock
                    key={item.key}
                    item={item}
                    onAnalyze={() => openLoopAnalysis(item, next?.kind === "assistant" ? next.text : undefined)}
                  />
                );
              }
              case "user":
                return (
                  <div key={item.key} className="group flex flex-col items-end gap-1">
                    <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl border border-[var(--border-hairline)] bg-[var(--secondary)] px-4 py-2 text-[14px] leading-relaxed text-[var(--foreground)]">
                      {item.text}
                    </div>
                    <CopyButton
                      text={item.text}
                      label="Copy message"
                      className="shrink-0 opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
                    />
                  </div>
                );
              case "assistant": {
                const prev = displayItems[idx - 1];
                const prevLoop = prev?.kind === "process_loop" ? prev : undefined;
                return (
                  <AssistantMessage
                    key={item.key}
                    item={item}
                    onAdvance={scrollIfNearBottom}
                    speechSupported={speech.supported}
                    speakingKey={speech.activeKey}
                    onSpeakToggle={handleSpeakToggle}
                    {...(onForkThread ? { onForkThread } : {})}
                    {...(prevLoop ? { onAnalyzeLoop: () => openLoopAnalysis(prevLoop, item.text) } : {})}
                  />
                );
              }
              case "permission":
                // Only pending/undecided cards land here; decided ones live in loops.
                return <PermissionCard key={item.key} item={item} onPermission={onPermission} />;
              case "error":
                return (
                  <Alert key={item.key} variant="destructive" className="text-sm">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{item.message}</span>
                  </Alert>
                );
              case "compaction":
                return <CompactionRow key={item.key} item={item} />;
              case "handoff":
                return <HandoffRow key={item.key} item={item} />;
            }
          })}
          {showWaitingLoader ? (
            <div className="flex items-center gap-2 px-1.5 py-1 text-xs" role="status" aria-live="polite">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--muted-foreground)]" />
              <span className="nc-shimmer-text font-medium">Cooking…</span>
            </div>
          ) : null}
          <LoopAnalysisDialog open={analysisOpen} onOpenChange={setAnalysisOpen} analysis={analysis} {...(onAskAI ? { onAskAI } : {})} />
        </div>
      </div>
      {speech.activeKey !== null ? <TtsPlayer speech={speech} /> : null}
    </>
  );
}
