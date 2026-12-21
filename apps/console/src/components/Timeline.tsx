import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { AlertTriangle, ArrowLeftRight, Check, Copy, Loader2, ShieldAlert, X } from "lucide-react";
import { groupTimelineForDisplay, type TimelineItem } from "../lib/timeline.js";
import { useSmoothStream } from "../state/useSmoothStream.js";
import { ProcessLoopBlock } from "./ProcessLoopBlock.js";
import { Alert } from "./ui/alert.js";
import { Button } from "./ui/button.js";

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLPreElement>(null);

  return (
    <div className="group relative">
      <button
        type="button"
        className="absolute right-2 top-2 z-10 inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--popover)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] group-hover:opacity-100"
        onClick={() => {
          void navigator.clipboard?.writeText(textRef.current?.innerText ?? "");
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <pre ref={textRef}>{children}</pre>
    </div>
  );
}

function AssistantMessage({
  item,
  onAdvance,
}: {
  item: Extract<TimelineItem, { kind: "assistant" }>;
  onAdvance: () => void;
}) {
  const { displayed, animating } = useSmoothStream(item.text, item.streaming);

  // Follow the reveal as it prints; the callback only pins scroll while the
  // user is near the bottom, so reading earlier output is never hijacked.
  useEffect(() => {
    onAdvance();
  }, [displayed, onAdvance]);

  return (
    <div className="max-w-full text-[var(--foreground)]">
      <div className="md-body">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
          components={{ pre: (p) => <CodeBlock>{p.children}</CodeBlock> }}
        >
          {displayed || (item.streaming ? "…" : "")}
        </ReactMarkdown>
      </div>
      {item.streaming || animating ? (
        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-[var(--primary)] align-middle" />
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
}: {
  items: TimelineItem[];
  recordsLength: number;
  expandThoughts?: boolean;
  isRunning?: boolean;
  onPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const displayItems = useMemo(() => groupTimelineForDisplay(items), [items]);
  const lastItem = displayItems[displayItems.length - 1];
  const showWaitingLoader =
    isRunning &&
    !(lastItem?.kind === "process_loop" && lastItem.streaming) &&
    !(lastItem?.kind === "assistant" && lastItem.streaming);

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
    <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-3.5">
        {items.length === 0 ? (
          <div className="py-12 text-center text-sm text-[var(--subtle-foreground)]">
            No messages yet. Send the first prompt below.
          </div>
        ) : null}
        {displayItems.map((item) => {
          switch (item.kind) {
            case "process_loop":
              return <ProcessLoopBlock key={item.key} item={item} />;
            case "user":
              return (
                <div key={item.key} className="flex justify-end">
                  <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl border border-[var(--border-hairline)] bg-[var(--secondary)] px-4 py-2 text-[14px] leading-relaxed text-[var(--foreground)]">
                    {item.text}
                  </div>
                </div>
              );
            case "assistant":
              return <AssistantMessage key={item.key} item={item} onAdvance={scrollIfNearBottom} />;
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
      </div>
    </div>
  );
}
