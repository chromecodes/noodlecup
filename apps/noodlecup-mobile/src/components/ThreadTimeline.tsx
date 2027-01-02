import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  GitFork,
  Info,
  Loader2,
  Pencil,
  Search,
  ShieldAlert,
  Square,
  Star,
  Terminal,
  Volume2,
  Wrench,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  formatDuration,
  formatToolAction,
  groupStepsIntoPhases,
  groupTimelineForDisplay,
  type DisplayTimelineItem,
  type ProcessPhase,
  type ProcessStep,
  type TimelineItem,
  type ToolCategory,
} from "../lib/timeline.js";
import { copyText } from "../lib/rpc.js";
import { normalizeSafeUrl, parseCalloutHeader, type CalloutKind } from "../lib/threadHelpers.js";
import { Button, IconButton } from "./ui/primitives.js";

function CategoryIcon({ category }: { category: ToolCategory }) {
  const style: React.CSSProperties = { width: 14, height: 14, flexShrink: 0, opacity: 0.65 };
  switch (category) {
    case "read": return <FileText aria-hidden style={style} />;
    case "list": return <Folder aria-hidden style={style} />;
    case "search": return <Search aria-hidden style={style} />;
    case "command": return <Terminal aria-hidden style={style} />;
    case "edit": return <Pencil aria-hidden style={style} />;
    case "other": return <Wrench aria-hidden style={style} />;
  }
}

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const text = String(children ?? "").replace(/\n$/, "");
  const lang = className?.replace(/^language-/, "") ?? "";
  return (
    <div style={{ position: "relative", margin: "0 0 8px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "4px 6px 4px 10px",
          borderTopLeftRadius: 10,
          borderTopRightRadius: 10,
          border: "1px solid var(--border-hairline)",
          borderBottom: "none",
          background: "var(--surface-raised)",
          fontSize: 11,
          color: "var(--subtle-foreground)",
          fontFamily: "var(--font-mono)",
        }}
      >
        <span>{lang || "code"}</span>
        <button
          type="button"
          aria-label={copied ? "Copied" : "Copy code"}
          onClick={() => {
            void copyText(text).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="nc-press"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            background: "transparent",
            border: "none",
            color: copied ? "var(--success-text)" : "var(--muted-foreground)",
            cursor: "pointer",
            fontSize: 11,
            padding: "2px 6px",
            borderRadius: 6,
          }}
        >
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre style={{ margin: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 }}>
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

function ThoughtBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? streaming;
  return (
    <div>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          minHeight: 32,
          padding: "3px 4px",
          background: "none",
          border: "none",
          color: "var(--subtle-foreground)",
          fontSize: 13,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <Brain size={14} aria-hidden style={{ flexShrink: 0, opacity: 0.65 }} />
        <span className={streaming ? "nc-shimmer-text" : undefined}>
          {streaming ? "Thinking…" : "Thought"}
        </span>
      </button>
      {open ? (
        <div
          style={{
            marginLeft: 8,
            maxHeight: 240,
            overflowY: "auto",
            borderLeft: "1px solid var(--border-hairline)",
            padding: "4px 0 4px 12px",
            fontSize: 12.5,
            lineHeight: 1.5,
            color: "var(--readback-foreground)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {text}
        </div>
      ) : null}
    </div>
  );
}

function ToolRow({ item }: { item: Extract<TimelineItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const action = formatToolAction(item);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          minHeight: 32,
          padding: "3px 4px",
          background: "none",
          border: "none",
          color: "var(--subtle-foreground)",
          fontSize: 13,
          textAlign: "left",
          cursor: "pointer",
          minWidth: 0,
        }}
      >
        <CategoryIcon category={action.category} />
        <span style={{ flexShrink: 0 }}>{action.verb}</span>
        {action.target ? (
          <span
            style={{
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              color: "var(--muted-foreground)",
            }}
          >
            {action.target}
          </span>
        ) : null}
        {item.error ? (
          <span style={{ flexShrink: 0, fontSize: 11, color: "var(--destructive-text)" }}>error</span>
        ) : null}
        {!item.done ? (
          <span
            className="nc-pulse-dot"
            aria-label="running"
            style={{ width: 6, height: 6, borderRadius: 999, background: "var(--attention)", flexShrink: 0, marginLeft: 2 }}
          />
        ) : null}
      </button>
      {open ? (
        <div
          style={{
            marginLeft: 8,
            borderLeft: "1px solid var(--border-hairline)",
            padding: "6px 0 6px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          {item.input ? (
            <pre
              className="nc-code"
              style={{
                margin: 0,
                padding: 8,
                borderRadius: 8,
                background: "var(--surface-recessed)",
                color: "var(--muted-foreground)",
                overflowX: "auto",
                fontSize: 11.5,
              }}
            >
              {item.input}
            </pre>
          ) : null}
          {item.output ? (
            <pre
              className="nc-code"
              style={{
                margin: 0,
                padding: 8,
                maxHeight: 220,
                overflow: "auto",
                borderRadius: 8,
                background: "var(--surface-recessed)",
                color: "var(--foreground)",
                fontSize: 11.5,
              }}
            >
              {item.output}
            </pre>
          ) : null}
          {item.error ? (
            <div style={{ color: "var(--destructive-text)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {item.error}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PermissionStepRow({ item }: { item: Extract<ProcessStep, { kind: "permission" }> }) {
  const [open, setOpen] = useState(false);
  const allowed = item.decision === "allow";
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          minHeight: 32,
          padding: "3px 4px",
          background: "none",
          border: "none",
          color: "var(--subtle-foreground)",
          fontSize: 13,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <ShieldAlert size={14} aria-hidden style={{ flexShrink: 0, opacity: 0.65 }} />
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--muted-foreground)" }}>
          {item.title}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, flexShrink: 0, color: allowed ? "var(--muted-foreground)" : "var(--destructive-text)" }}>
          {allowed ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />}
          {allowed ? "allowed" : "denied"}
        </span>
      </button>
      {open && item.description ? (
        <div style={{ marginLeft: 8, borderLeft: "1px solid var(--border-hairline)", padding: "4px 0 4px 12px", fontSize: 12, color: "var(--muted-foreground)" }}>
          {item.description}
        </div>
      ) : null}
    </div>
  );
}

function PhaseSection({ phase }: { phase: ProcessPhase }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (phase.streaming || phase.errorCount > 0);
  return (
    <div>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          minHeight: 30,
          padding: "2px 4px",
          background: "none",
          border: "none",
          fontSize: 13,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <span
          className={phase.streaming ? "nc-shimmer-text" : undefined}
          style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: phase.streaming ? undefined : "var(--muted-foreground)" }}
        >
          {phase.summary}
        </span>
        {phase.errorCount > 0 ? (
          <span style={{ flexShrink: 0, fontSize: 11.5, color: "var(--subtle-foreground)" }}>
            {phase.errorCount} error{phase.errorCount === 1 ? "" : "s"}
          </span>
        ) : null}
        {open ? (
          <ChevronDown size={13} aria-hidden style={{ flexShrink: 0, color: "var(--subtle-foreground)" }} />
        ) : (
          <ChevronRight size={13} aria-hidden style={{ flexShrink: 0, color: "var(--subtle-foreground)" }} />
        )}
      </button>
      {open ? (
        <div style={{ marginTop: 2, paddingLeft: 8, display: "flex", flexDirection: "column", gap: 2 }}>
          {phase.steps.map((step) => {
            switch (step.kind) {
              case "thinking":
                return <ThoughtBlock key={step.key} text={step.text} streaming={step.streaming} />;
              case "tool":
                return <ToolRow key={step.key} item={step} />;
              case "permission":
                return <PermissionStepRow key={step.key} item={step} />;
            }
          })}
        </div>
      ) : null}
    </div>
  );
}

function ProcessLoopBlock({ item }: { item: Extract<DisplayTimelineItem, { kind: "process_loop" }> }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? item.streaming;
  const phases = useMemo(() => groupStepsIntoPhases(item.steps), [item.steps]);
  const dur = item.durationMs !== undefined ? formatDuration(item.durationMs) : "";
  const label = item.streaming
    ? "Working…"
    : item.toolCount > 0
      ? `Worked · ${item.toolCount} tool${item.toolCount === 1 ? "" : "s"}${dur ? ` · ${dur}` : ""}`
      : dur
        ? `Worked for ${dur}`
        : "Worked";

  return (
    <div style={{ margin: "4px 0 10px" }}>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          minHeight: 32,
          padding: "2px 6px",
          borderRadius: 8,
          background: "none",
          border: "none",
          fontSize: 13,
          color: "var(--subtle-foreground)",
          cursor: "pointer",
        }}
      >
        <span className={item.streaming ? "nc-shimmer-text" : undefined}>{label}</span>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
      </button>
      {open ? (
        <div
          style={{
            marginLeft: 6,
            marginTop: 4,
            borderLeft: "1px solid var(--border-hairline)",
            paddingLeft: 12,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {phases.map((phase) => <PhaseSection key={phase.key} phase={phase} />)}
        </div>
      ) : null}
    </div>
  );
}

function HairlineDivider({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "destructive" }) {
  const color = tone === "destructive" ? "var(--destructive-text)" : "var(--subtle-foreground)";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0 10px", fontSize: 11.5, color }}>
      <span aria-hidden style={{ flex: 1, height: 1, background: "var(--border-hairline)" }} />
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, maxWidth: "85%", textAlign: "center" }}>{children}</span>
      <span aria-hidden style={{ flex: 1, height: 1, background: "var(--border-hairline)" }} />
    </div>
  );
}

function MessageActionBar({
  text,
  isSpeaking,
  ttsBusy,
  onCopy,
  onRate,
  onSpeakToggle,
  onFork,
}: {
  text: string;
  isSpeaking: boolean;
  ttsBusy: boolean;
  onCopy: (text: string) => void;
  onRate: (rating: number) => void;
  onSpeakToggle: (text: string) => void;
  onFork?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const btnStyle: React.CSSProperties = {
    background: "transparent",
    border: "1px solid var(--border-hairline)",
    borderRadius: 7,
    color: "var(--muted-foreground)",
  };
  return (
    <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
      <IconButton
        label={copied ? "Copied" : "Copy message"}
        size={28}
        style={btnStyle}
        onClick={() => {
          onCopy(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        }}
      >
        {copied ? <Check size={13} aria-hidden style={{ color: "var(--success-text)" }} /> : <Copy size={13} aria-hidden />}
      </IconButton>
      <span role="group" aria-label="Rate this reply" style={{ display: "inline-flex", gap: 0, padding: "0 2px" }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <IconButton key={n} size={26} label={`Rate ${n} of 5`} onClick={() => onRate(n)}>
            <Star size={12} aria-hidden style={{ color: "var(--subtle-foreground)" }} />
          </IconButton>
        ))}
      </span>
      <IconButton
        label={isSpeaking ? "Stop reading" : ttsBusy ? "Speaking…" : "Listen"}
        size={28}
        disabled={ttsBusy && !isSpeaking}
        style={btnStyle}
        onClick={() => onSpeakToggle(text)}
      >
        {isSpeaking ? <Square size={12} aria-hidden /> : <Volume2 size={13} aria-hidden />}
      </IconButton>
      {onFork ? (
        <IconButton label="Fork from here" size={28} style={btnStyle} onClick={onFork}>
          <GitFork size={13} aria-hidden />
        </IconButton>
      ) : null}
    </div>
  );
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractNodeText(props?.children);
  }
  return "";
}

const CALLOUT_TONE: Record<CalloutKind, { label: string; border: string; bg: string; color: string }> = {
  NOTE: {
    label: "Note",
    border: "var(--primary)",
    bg: "var(--surface-selected)",
    color: "var(--primary)",
  },
  TIP: {
    label: "Tip",
    border: "var(--success)",
    bg: "var(--surface-selected)",
    color: "var(--success-text)",
  },
  IMPORTANT: {
    label: "Important",
    border: "var(--primary)",
    bg: "var(--surface-selected)",
    color: "var(--primary)",
  },
  WARNING: {
    label: "Warning",
    border: "var(--warning)",
    bg: "var(--surface-warning)",
    color: "var(--warning-text)",
  },
  CAUTION: {
    label: "Caution",
    border: "var(--destructive)",
    bg: "var(--surface-destructive)",
    color: "var(--destructive-text)",
  },
};

function highlightSearchText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length <= 1) return text;
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={i}
        style={{
          background: "var(--surface-warning)",
          color: "var(--warning-text)",
          borderRadius: 3,
          padding: "0 2px",
        }}
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

const markdownComponents = {
  pre({ children }: { children?: ReactNode }) {
    return <>{children}</>;
  },
  code({ className, children, ...props }: { className?: string; children?: ReactNode }) {
    const isBlock = Boolean(className) || String(children ?? "").includes("\n");
    if (isBlock) {
      return <CodeBlock className={className}>{children}</CodeBlock>;
    }
    return <code className={className} {...props}>{children}</code>;
  },
  table({ children }: { children?: ReactNode }) {
    return (
      <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch", margin: "8px 0" }}>
        <table>{children}</table>
      </div>
    );
  },
  a({ href, children }: { href?: string; children?: ReactNode }) {
    const safe = href ? normalizeSafeUrl(href) : null;
    if (!safe) return <span>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  blockquote({ children }: { children?: ReactNode }) {
    const raw = extractNodeText(children);
    const parsed = parseCalloutHeader(raw);
    if (!parsed) {
      return <blockquote>{children}</blockquote>;
    }
    const tone = CALLOUT_TONE[parsed.kind];
    return (
      <div
        role="note"
        style={{
          margin: "8px 0",
          borderLeft: `3px solid ${tone.border}`,
          background: tone.bg,
          borderRadius: "0 10px 10px 0",
          padding: "8px 12px",
          fontSize: 13.5,
          lineHeight: 1.5,
        }}
      >
        <div style={{ fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: tone.color, marginBottom: 3 }}>
          {tone.label}
        </div>
        <div style={{ color: "var(--foreground)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {parsed.body.trim()}
        </div>
      </div>
    );
  },
};

export interface ThreadTimelineProps {
  items: TimelineItem[];
  pendingCount: number;
  speakingKey: string | null;
  ttsBusy: boolean;
  searchQuery?: string;
  activeMatchKey?: string | null;
  onCopy: (text: string) => void;
  onRate: (rating: number) => void;
  onSpeakToggle: (key: string, text: string) => void;
  onFork?: (upToSeq: number) => void;
  onPermission: (reqId: string, decision: "allow" | "deny") => void;
  onPermissionAll?: (decision: "allow" | "deny") => void;
}

export function ThreadTimeline({
  items,
  pendingCount,
  speakingKey,
  ttsBusy,
  searchQuery = "",
  activeMatchKey = null,
  onCopy,
  onRate,
  onSpeakToggle,
  onFork,
  onPermission,
  onPermissionAll,
}: ThreadTimelineProps) {
  const displayItems = useMemo(() => groupTimelineForDisplay(items), [items]);
  const q = searchQuery.trim().toLowerCase();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {displayItems.map((item) => {
        const isActiveMatch = activeMatchKey !== null && item.key === activeMatchKey;
        const isSearchMatch =
          q.length > 0 &&
          ((item.kind === "user" || item.kind === "assistant") && item.text.toLowerCase().includes(q));
        const matchHighlightStyle: React.CSSProperties | undefined = isActiveMatch
          ? {
              borderRadius: 10,
              outline: "1px solid var(--warning)",
              background: "var(--surface-warning)",
              padding: "4px 6px",
              margin: "0 -6px",
            }
          : isSearchMatch
            ? {
                borderRadius: 10,
                background: "var(--surface-selected)",
                padding: "4px 6px",
                margin: "0 -6px",
              }
            : undefined;

        switch (item.kind) {
          case "user":
            return (
              <div
                key={item.key}
                data-timeline-key={item.key}
                style={{ display: "flex", justifyContent: "flex-end", margin: "4px 0 12px", ...matchHighlightStyle }}
              >
                <div
                  style={{
                    maxWidth: "85%",
                    background: "var(--surface-selected)",
                    border: "1px solid var(--surface-selected-border)",
                    borderRadius: 14,
                    padding: "8px 12px",
                    fontSize: 14,
                    lineHeight: 1.5,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {q ? highlightSearchText(item.text, q) : item.text}
                </div>
              </div>
            );

          case "process_loop":
            return <ProcessLoopBlock key={item.key} item={item} />;

          case "assistant":
            return (
              <div
                key={item.key}
                data-timeline-key={item.key}
                style={{ margin: "2px 0 12px", maxWidth: "100%", ...matchHighlightStyle }}
              >
                <div className="nc-markdown" style={{ fontSize: 14, lineHeight: 1.55 }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {item.text || (item.streaming ? "…" : "")}
                  </ReactMarkdown>
                </div>
                {item.streaming ? (
                  <span
                    className="nc-pulse-dot"
                    aria-label="Streaming"
                    style={{
                      display: "inline-block",
                      width: 6,
                      height: 14,
                      borderRadius: 2,
                      background: "var(--primary)",
                      verticalAlign: "middle",
                      marginLeft: 2,
                    }}
                  />
                ) : item.text ? (
                  <MessageActionBar
                    text={item.text}
                    isSpeaking={speakingKey === item.key}
                    ttsBusy={ttsBusy}
                    onCopy={onCopy}
                    onRate={onRate}
                    onSpeakToggle={(text) => onSpeakToggle(item.key, text)}
                    {...(onFork && (item.upToSeq ?? item.seq) !== undefined
                      ? { onFork: () => onFork((item.upToSeq ?? item.seq)!) }
                      : {})}
                  />
                ) : null}
              </div>
            );

          case "permission":
            return (
              <div
                key={item.key}
                style={{
                  margin: "6px 0 12px",
                  borderRadius: 14,
                  border: "1px solid var(--surface-warning-border)",
                  background: "var(--surface-warning)",
                  padding: "12px 14px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700, color: "var(--warning-text)" }}>
                  <ShieldAlert size={16} aria-hidden style={{ flexShrink: 0 }} />
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.title}
                  </span>
                  {pendingCount > 1 ? (
                    <span className="tnum" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--muted-foreground)" }}>
                      {pendingCount} pending
                    </span>
                  ) : null}
                </div>
                {item.description ? (
                  <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.45, color: "var(--muted-foreground)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {item.description}
                  </div>
                ) : null}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                  <Button variant="primary" style={{ flex: "1 1 auto", minHeight: 40 }} onClick={() => onPermission(item.requestId, "allow")}>
                    <Check size={15} aria-hidden /> Approve
                  </Button>
                  {onPermissionAll && pendingCount > 1 ? (
                    <Button variant="secondary" style={{ flex: "1 1 auto", minHeight: 40 }} onClick={() => onPermissionAll("allow")}>
                      <Check size={15} aria-hidden /> Accept all
                    </Button>
                  ) : null}
                  <Button variant="destructive" style={{ flex: "1 1 auto", minHeight: 40 }} onClick={() => onPermission(item.requestId, "deny")}>
                    <X size={15} aria-hidden /> Deny
                  </Button>
                </div>
              </div>
            );

          case "compaction":
            if (item.status === "started" || item.status === "in_progress") {
              return (
                <HairlineDivider key={item.key}>
                  <Loader2 size={12} aria-hidden className="nc-spin" />
                  <span>Compacting context…</span>
                </HairlineDivider>
              );
            }
            if (item.status === "completed") {
              return (
                <HairlineDivider key={item.key}>
                  <Check size={12} aria-hidden />
                  <span>Context compacted</span>
                </HairlineDivider>
              );
            }
            if (item.status === "cancelled") {
              return (
                <HairlineDivider key={item.key}>
                  <span>{item.error ?? "Compaction cancelled"}</span>
                </HairlineDivider>
              );
            }
            return (
              <HairlineDivider key={item.key} tone="destructive">
                <AlertTriangle size={12} aria-hidden />
                <span>Compaction failed{item.error ? `: ${item.error}` : ""}</span>
              </HairlineDivider>
            );

          case "handoff":
            return (
              <HairlineDivider key={item.key}>
                <ArrowLeftRight size={12} aria-hidden />
                <span>Switched to {item.profileName}</span>
              </HairlineDivider>
            );

          case "error":
            return (
              <div
                key={item.key}
                role="alert"
                style={{
                  margin: "6px 0 12px",
                  borderRadius: 12,
                  border: "1px solid var(--surface-destructive-border)",
                  background: "var(--surface-destructive)",
                  color: "var(--destructive-text)",
                  padding: "10px 12px",
                  fontSize: 13.5,
                  lineHeight: 1.45,
                  display: "flex",
                  gap: 8,
                  alignItems: "flex-start",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                <AlertTriangle size={15} aria-hidden style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{item.message}</span>
              </div>
            );

          case "notice":
            return (
              <HairlineDivider key={item.key}>
                <Info size={12} aria-hidden />
                <span>{item.text}</span>
              </HairlineDivider>
            );

          case "html_artifact":
            return (
              <HairlineDivider key={item.key}>
                <FileText size={12} aria-hidden />
                <span>HTML artifact: {item.title}</span>
              </HairlineDivider>
            );
        }
      })}
    </div>
  );
}
