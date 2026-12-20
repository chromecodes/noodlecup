import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type {
  NormalizedEvent,
  ProfileDiscovery,
  ProfileRecord,
  ProjectRecord,
  ThreadEventRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import { api, ApiError, parseQuota, wsUrl, type HarnessInfo } from "./api.js";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  BrandMark,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderIcon,
  FolderPlusIcon,
  MessageIcon,
  MoonIcon,
  PanelLeftIcon,
  PlusIcon,
  RefreshIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SparklesIcon,
  SquareIcon,
  SunIcon,
  TrashIcon,
  WrenchIcon,
  XIcon,
} from "./icons.js";

// ---------- theme persistence ----------
type ThemeMode = "dark" | "light";
const THEME_KEY = "noodlecup:theme";
const THOUGHTS_KEY = "noodlecup:expand-thoughts";

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch { /* ignore */ }
  return "dark";
}

function readInitialExpandThoughts(): boolean {
  try { return localStorage.getItem(THOUGHTS_KEY) === "1"; } catch { return false; }
}

// ---------- timeline folding ----------
type TimelineItem =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string; streaming: boolean }
  | { kind: "thinking"; key: string; text: string; streaming: boolean }
  | { kind: "tool"; key: string; toolCallId: string; name: string; input?: string; output?: string; error?: string; done: boolean }
  | { kind: "permission"; key: string; requestId: string; title: string; description?: string; decision?: "allow" | "deny" }
  | { kind: "error"; key: string; message: string };

function parsePayload(r: ThreadEventRecord): NormalizedEvent | null {
  try { return JSON.parse(r.payloadJson) as NormalizedEvent; } catch { return null; }
}

function fold(records: ThreadEventRecord[], isRunning: boolean): TimelineItem[] {
  const items: TimelineItem[] = [];
  let currentAssistant: { kind: "assistant"; key: string; text: string; streaming: boolean } | null = null;
  let currentThinking: { kind: "thinking"; key: string; text: string; streaming: boolean } | null = null;

  const settleThinking = () => {
    if (currentThinking) {
      currentThinking.streaming = false;
      currentThinking = null;
    }
  };
  const settleAssistant = () => {
    if (currentAssistant) {
      currentAssistant.streaming = false;
      currentAssistant = null;
    }
  };

  for (const r of records) {
    const e = parsePayload(r);
    if (!e) continue;
    switch (e.type) {
      case "user_message":
        settleThinking();
        settleAssistant();
        items.push({ kind: "user", key: `s${r.seq}`, text: e.text });
        break;
      case "thinking":
        settleAssistant();
        if (currentThinking) {
          currentThinking.text += e.text;
        } else {
          currentThinking = { kind: "thinking", key: `s${r.seq}`, text: e.text, streaming: true };
          items.push(currentThinking);
        }
        break;
      case "assistant_delta":
        settleThinking();
        if (!currentAssistant) {
          currentAssistant = { kind: "assistant", key: `s${r.seq}`, text: "", streaming: true };
          items.push(currentAssistant);
        }
        currentAssistant.text += e.text;
        break;
      case "assistant_message":
        settleThinking();
        if (currentAssistant) {
          currentAssistant.text = e.text || currentAssistant.text;
          currentAssistant.streaming = false;
        } else {
          items.push({ kind: "assistant", key: `s${r.seq}`, text: e.text, streaming: false });
        }
        currentAssistant = null;
        break;
      case "tool_call":
        settleThinking();
        settleAssistant();
        items.push({
          kind: "tool",
          key: `s${r.seq}`,
          toolCallId: e.toolCallId,
          name: e.name,
          ...(e.input !== undefined ? { input: JSON.stringify(e.input, null, 2) } : {}),
          done: false,
        });
        break;
      case "tool_result": {
        settleThinking();
        settleAssistant();
        const existing = [...items]
          .reverse()
          .find((i): i is Extract<TimelineItem, { kind: "tool" }> => i.kind === "tool" && i.toolCallId === e.toolCallId);
        if (existing) {
          existing.done = true;
          if (e.output !== undefined) existing.output = e.output;
          if (e.error) existing.error = e.error;
        } else {
          items.push({
            kind: "tool",
            key: `s${r.seq}`,
            toolCallId: e.toolCallId,
            name: e.name ?? "tool",
            ...(e.output !== undefined ? { output: e.output } : {}),
            ...(e.error ? { error: e.error } : {}),
            done: true,
          });
        }
        break;
      }
      case "permission_request":
        settleThinking();
        settleAssistant();
        items.push({
          kind: "permission",
          key: `s${r.seq}`,
          requestId: e.requestId,
          title: e.title ?? "Permission requested",
          ...(e.description ? { description: e.description } : {}),
        });
        break;
      case "permission_response": {
        settleThinking();
        const existing = [...items]
          .reverse()
          .find((i): i is Extract<TimelineItem, { kind: "permission" }> => i.kind === "permission" && i.requestId === e.requestId);
        if (existing) existing.decision = e.decision;
        break;
      }
      case "error":
        settleThinking();
        settleAssistant();
        items.push({ kind: "error", key: `s${r.seq}`, message: e.message });
        break;
      case "status":
        if (e.status !== "running") {
          settleThinking();
          settleAssistant();
        }
        break;
    }
  }
  // If the thread is no longer running, mark tail blocks settled.
  if (!isRunning) {
    settleThinking();
    settleAssistant();
  }
  return items;
}

// ---------- small components ----------
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLPreElement>(null);
  return (
    <div className="group relative">
      <button
        type="button"
        className="absolute right-2 top-2 z-10 inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--popover)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] group-hover:opacity-100"
        onClick={() => {
          void navigator.clipboard?.writeText(textRef.current?.innerText ?? "");
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? <CheckIcon width={12} height={12} /> : <CopyIcon width={12} height={12} />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      <pre ref={textRef}>{children}</pre>
    </div>
  );
}

function Markdown({ text }: { text: string }) {
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{ pre: (p) => <CodeBlock>{p.children}</CodeBlock> }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function StatusDot({ status }: { status: string }) {
  if (status === "running") {
    return <span className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" title="running" />;
  }
  if (status === "error") {
    return <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--destructive)]" title="error" />;
  }
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--success)]" title="idle" />;
}

function ThoughtBlock({ text, streaming, forceOpen }: { text: string; streaming: boolean; forceOpen: boolean }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (streaming || forceOpen);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (streaming && open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [text, streaming, open]);

  const preview = useMemo(() => {
    const clean = text.replace(/\s+/g, " ").trim();
    return clean.length > 90 ? clean.slice(0, 90) + "…" : clean;
  }, [text]);
  const words = useMemo(() => text.trim().split(/\s+/).filter(Boolean).length, [text]);

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[var(--readback-foreground)] transition hover:bg-[var(--state-hover)]"
      >
        {open ? <ChevronDownIcon width={13} height={13} className="shrink-0 opacity-70" /> : <ChevronRightIcon width={13} height={13} className="shrink-0 opacity-70" />}
        <SparklesIcon width={13} height={13} className={`shrink-0 ${streaming ? "animate-pulse text-[var(--primary)]" : "opacity-75"}`} />
        <span className={`font-medium ${streaming ? "text-[var(--foreground)]" : ""}`}>{streaming ? "Thinking…" : "Thought"}</span>
        {!open && preview ? (
          <span className="min-w-0 flex-1 truncate text-[var(--subtle-foreground)]">{preview}</span>
        ) : (
          <span className="flex-1" />
        )}
        <span className="shrink-0 tabular-nums text-[11px] text-[var(--subtle-foreground)]">{words}w</span>
      </button>
      {open ? (
        <div
          ref={scrollRef}
          className="max-h-72 overflow-y-auto border-t border-[var(--border-hairline)] px-3 py-2 font-[var(--font-sans)] text-[13px] leading-relaxed text-[var(--readback-foreground)]"
        >
          <div className="border-l-2 border-[var(--surface-selected-border)] pl-3 whitespace-pre-wrap">{text}</div>
        </div>
      ) : null}
    </div>
  );
}

function ToolRow({ item }: { item: Extract<TimelineItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)]"
      >
        {open ? <ChevronDownIcon width={13} height={13} className="shrink-0 opacity-70" /> : <ChevronRightIcon width={13} height={13} className="shrink-0 opacity-70" />}
        <WrenchIcon width={13} height={13} className="shrink-0 opacity-80" />
        <span className="truncate font-mono text-[12px] text-[var(--foreground)]">{item.name}</span>
        <span className="flex-1" />
        {item.done ? (
          item.error ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--destructive-text)]"><AlertTriangleIcon width={12} height={12} />error</span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]"><CheckIcon width={12} height={12} />done</span>
          )
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--attention)]"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--attention)]" />running</span>
        )}
      </button>
      {open ? (
        <div className="space-y-2 border-t border-[var(--border-hairline)] p-3 text-xs">
          {item.input ? (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--subtle-foreground)]">Input</div>
              <pre className="overflow-x-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">{item.input}</pre>
            </div>
          ) : null}
          {item.output ? (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--subtle-foreground)]">Output</div>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">{item.output}</pre>
            </div>
          ) : null}
          {item.error ? <div className="text-[var(--destructive-text)]">Error: {item.error}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

function quotaBadge(p: ProfileRecord): string | null {
  const q = parseQuota(p);
  if (q) return `${q.usedPct}% used`;
  return p.planLabel ?? null;
}

const controlCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1 text-xs text-[var(--foreground)] outline-none transition hover:bg-[var(--state-hover)] focus:border-[var(--ring)]";

// ---------- main app ----------
export function App() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [expandThoughts, setExpandThoughts] = useState<boolean>(readInitialExpandThoughts);
  const [view, setView] = useState<"chat" | "providers">("chat");
  const [collapsed, setCollapsed] = useState(false);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [harnesses, setHarnesses] = useState<HarnessInfo[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [records, setRecords] = useState<ThreadEventRecord[]>([]);
  const [discoveries, setDiscoveries] = useState<Record<string, ProfileDiscovery>>({});
  const [wsState, setWsState] = useState<"connecting" | "open" | "closed">("connecting");
  const [composer, setComposer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [secretBackend, setSecretBackend] = useState<string>("");
  const [addingProject, setAddingProject] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem(THOUGHTS_KEY, expandThoughts ? "1" : "0"); } catch { /* ignore */ }
  }, [expandThoughts]);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const activeProfile = profiles.find((p) => p.id === activeThread?.profileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeThread?.projectId) ?? null;
  const isRunning = activeThread?.status === "running";
  const timeline = useMemo(() => fold(records, isRunning), [records, isRunning]);

  const refreshAll = useCallback(async () => {
    try {
      const [ps, prs, ts, hs] = await Promise.all([api.projects(), api.profiles(), api.threads(), api.harnesses()]);
      setProjects(ps); setProfiles(prs); setThreads(ts); setHarnesses(hs);
      setActiveThreadId((cur) => cur ?? ts[0]?.id ?? null);
    } catch (e: any) { setError(String(e?.message ?? e)); }
  }, []);

  useEffect(() => { void refreshAll(); void api.health().then((h) => setSecretBackend(h.secretBackend)).catch(() => {}); }, [refreshAll]);

  // Initial + afterSeq replay load when thread changes
  useEffect(() => {
    if (!activeThreadId) { setRecords([]); lastSeqRef.current = 0; return; }
    let cancelled = false;
    setRecords([]); lastSeqRef.current = 0;
    void api.events(activeThreadId, 0).then((evs) => {
      if (cancelled) return;
      setRecords(evs);
      lastSeqRef.current = evs[evs.length - 1]?.seq ?? 0;
    }).catch((e) => { if (!cancelled) setError(String(e?.message ?? e)); });
    return () => { cancelled = true; };
  }, [activeThreadId]);

  // WebSocket subscribe with reconnect + afterSeq replay handled server-side.
  useEffect(() => {
    if (!activeThreadId) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;
      setWsState("connecting");
      ws.onopen = () => {
        setWsState("open");
        ws.send(JSON.stringify({ type: "subscribe", threadId: activeThreadId, afterSeq: lastSeqRef.current }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; record?: ThreadEventRecord };
          if (msg.type === "event" && msg.record) {
            const rec = msg.record;
            if (rec.seq > lastSeqRef.current) {
              lastSeqRef.current = rec.seq;
              setRecords((cur) => (cur.some((r) => r.seq === rec.seq) ? cur : [...cur, rec]));
            }
            if (rec.type === "status" || rec.type === "error") void refreshAll();
          }
        } catch { /* ignore */ }
      };
      ws.onclose = () => { setWsState("closed"); if (!closed) retry = setTimeout(connect, 1000); };
      ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
    };
    connect();
    return () => { closed = true; if (retry) clearTimeout(retry); try { wsRef.current?.close(); } catch { /* noop */ } };
  }, [activeThreadId, refreshAll]);

  // Safety poll for thread statuses (sidebar dots)
  useEffect(() => {
    const t = setInterval(() => { void api.threads().then(setThreads).catch(() => {}); }, 4000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [timeline.length, records.length]);

  // Fetch models for active profile (dynamic model picker)
  useEffect(() => {
    if (!activeThread?.profileId || discoveries[activeThread.profileId]) return;
    const pid = activeThread.profileId;
    void api.discover(pid).then((d) => { setDiscoveries((cur) => ({ ...cur, [pid]: d })); void refreshAll(); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThread?.profileId]);

  const modelsForActive = activeThread ? (discoveries[activeThread.profileId]?.models ?? []) : [];

  const newThread = async () => {
    const profile = profiles.find((p) => p.status === "ready") ?? profiles[0];
    if (!profile) {
      setError("Add a provider profile first to start a thread.");
      setView("providers");
      return;
    }
    const project = (activeThread ? projects.find((p) => p.id === activeThread.projectId) : undefined) ?? projects[0];
    if (!project) {
      setCollapsed(false);
      setAddingProject(true);
      setError("Add a project folder first — your profile is ready. Once added, click + New Thread again (or it starts right below).");
      return;
    }
    try {
      setError(null);
      const t = await api.createThread({ projectId: project.id, profileId: profile.id, title: "New Thread" });
      setThreads((cur) => [t, ...cur]);
      setActiveThreadId(t.id);
      setView("chat");
    } catch (e: any) { setError(String(e?.message ?? e)); }
  };

  const handleCreateProject = async (name: string, rootPath: string) => {
    const created = await api.createProject({ name, rootPath });
    setAddingProject(false);
    setError(null);
    await refreshAll();
    // If the user already has a profile and no threads yet, start their first thread right away.
    const readyProfile = profiles.find((p) => p.status === "ready") ?? profiles[0];
    if (readyProfile && threads.length === 0) {
      const t = await api.createThread({ projectId: created.id, profileId: readyProfile.id, title: "New Thread" });
      setThreads((cur) => [t, ...cur]);
      setActiveThreadId(t.id);
      setView("chat");
    }
  };

  const send = async () => {
    const text = composer.trim();
    if (!text || !activeThreadId) return;
    setComposer("");
    try { await api.sendMessage(activeThreadId, text); void refreshAll(); }
    catch (e: any) { setError(String(e?.message ?? e)); setComposer(text); }
  };

  const patchActive = async (patch: Parameters<typeof api.patchThread>[1]) => {
    if (!activeThreadId) return;
    try { const t = await api.patchThread(activeThreadId, patch); setThreads((cur) => cur.map((x) => (x.id === t.id ? t : x))); }
    catch (e: any) { setError(String(e?.message ?? e)); }
  };

  if (view === "providers") {
    return (
      <ProvidersView
        harnesses={harnesses}
        profiles={profiles}
        secretBackend={secretBackend}
        notice={error}
        onDismissNotice={() => setError(null)}
        onBack={() => setView("chat")}
        onChanged={refreshAll}
        theme={theme}
        onToggleTheme={() => setTheme((m) => (m === "dark" ? "light" : "dark"))}
      />
    );
  }

  return (
    <div className="flex h-full bg-[var(--canvas)] text-[var(--foreground)]">
      {/* Sidebar */}
      {!collapsed ? (
        <aside className="flex w-[260px] shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)]">
          <div className="flex items-center justify-between px-3 py-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[var(--sidebar-foreground)]">
              <BrandMark className="text-[var(--primary)]" width={16} height={16} />
              <span>Noodlecup</span>
            </div>
            <button
              type="button"
              className="rounded-md p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
              onClick={() => setCollapsed(true)}
              title="Collapse sidebar"
            >
              <PanelLeftIcon width={15} height={15} />
            </button>
          </div>
          <div className="px-2.5 pb-2">
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
              onClick={() => void newThread()}
            >
              <PlusIcon width={14} height={14} />
              <span>New Thread</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            <div className="flex items-center justify-between px-1.5 py-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">Projects</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                onClick={() => setAddingProject(!addingProject)}
              >
                <FolderPlusIcon width={12} height={12} />
                <span>Add</span>
              </button>
            </div>
            {addingProject ? <AddProjectForm onDone={handleCreateProject} onCancel={() => setAddingProject(false)} /> : null}
            {projects.map((p) => (
              <div key={p.id} className="mb-2.5">
                <div className="group flex items-center justify-between gap-1 px-1.5 py-0.5 text-xs text-[var(--muted-foreground)]">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--foreground)]" title={p.rootPath}>
                    <FolderIcon width={13} height={13} className="shrink-0 text-[var(--subtle-foreground)]" />
                    <span className="truncate">{p.name}</span>
                  </span>
                  <button
                    type="button"
                    className="rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--surface-destructive)] hover:text-[var(--destructive-text)] group-hover:opacity-100"
                    title="Delete project"
                    onClick={() => { void api.deleteProject(p.id).then(refreshAll); }}
                  >
                    <TrashIcon width={12} height={12} />
                  </button>
                </div>
                <div className="mt-0.5 space-y-0.5">
                  {threads.filter((t) => t.projectId === p.id).map((t) => {
                    const prof = profiles.find((x) => x.id === t.profileId);
                    const selected = t.id === activeThreadId;
                    return (
                      <button
                        type="button"
                        key={t.id}
                        onClick={() => setActiveThreadId(t.id)}
                        className={`flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-[13px] transition ${
                          selected
                            ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                            : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                        }`}
                      >
                        <StatusDot status={t.status} />
                        <span className="flex-1 truncate">{t.title}</span>
                        {prof ? (
                          <span className="shrink-0 rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                            {prof.harnessId === "antigravity" ? "agy" : prof.harnessId}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                  {threads.filter((t) => t.projectId === p.id).length === 0 ? (
                    <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No threads</div>
                  ) : null}
                </div>
              </div>
            ))}
            {projects.length === 0 ? (
              <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No projects yet. Click “Add” above.</div>
            ) : null}
          </div>
          <div className="flex items-center border-t border-[var(--sidebar-border)] px-2 py-2">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
              onClick={() => setView("providers")}
            >
              <SlidersIcon width={14} height={14} className="shrink-0" />
              <span className="truncate">Providers &amp; Accounts</span>
            </button>
            <button
              type="button"
              className="rounded-lg p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
              onClick={() => setTheme((m) => (m === "dark" ? "light" : "dark"))}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              aria-label="Toggle color theme"
            >
              {theme === "dark" ? <SunIcon width={14} height={14} /> : <MoonIcon width={14} height={14} />}
            </button>
          </div>
        </aside>
      ) : (
        <div className="flex w-10 shrink-0 flex-col items-center border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] py-2.5">
          <button
            type="button"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            onClick={() => setCollapsed(false)}
            title="Expand sidebar"
          >
            <PanelLeftIcon width={15} height={15} />
          </button>
        </div>
      )}

      {/* Main */}
      <main className="flex min-w-0 flex-1 flex-col bg-[var(--background)]">
        {error ? (
          <div className="flex items-center gap-2 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-4 py-1.5 text-xs text-[var(--destructive-text)]">
            <AlertTriangleIcon width={13} height={13} className="shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" className="rounded p-0.5 hover:bg-[var(--state-hover)]" onClick={() => setError(null)} aria-label="Dismiss error">
              <XIcon width={13} height={13} />
            </button>
          </div>
        ) : null}

        {activeThread ? (
          <>
            <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-scrim)] px-4 py-2 backdrop-blur-md">
              <MessageIcon width={14} height={14} className="shrink-0 text-[var(--subtle-foreground)]" />
              <input
                key={activeThread.id}
                defaultValue={activeThread.title}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== activeThread.title) void patchActive({ title: v }); }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className="min-w-[140px] flex-1 rounded-md bg-transparent px-1.5 py-1 text-sm font-medium text-[var(--foreground)] outline-none transition hover:bg-[var(--state-hover)] focus:bg-[var(--state-hover)]"
                title="Thread title"
              />
              <select
                aria-label="Profile"
                value={activeThread.profileId}
                onChange={(e) => {
                  const pid = e.target.value;
                  const prof = profiles.find((p) => p.id === pid);
                  void patchActive({ profileId: pid, ...(prof?.defaultModel ? { model: prof.defaultModel } : {}) });
                }}
                className={`max-w-[250px] ${controlCls}`}
              >
                {harnesses.map((h) => (
                  <optgroup key={h.harnessId} label={h.displayName}>
                    {profiles.filter((p) => p.harnessId === h.harnessId).map((p) => {
                      const qb = quotaBadge(p);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name}{p.accountLabel ? ` · ${p.accountLabel}` : ""}{p.planLabel ? ` · ${p.planLabel}` : ""}{qb ? ` · ${qb}` : ""} · {p.status}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
              <select
                aria-label="Model"
                value={activeThread.model ?? ""}
                onChange={(e) => void patchActive({ model: e.target.value || null })}
                className={`max-w-[220px] ${controlCls}`}
              >
                <option value="">{activeProfile?.defaultModel ? `Default (${activeProfile.defaultModel})` : "Profile default"}</option>
                {modelsForActive.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                {activeThread.model && !modelsForActive.some((m) => m.id === activeThread.model) ? (
                  <option value={activeThread.model}>{activeThread.model}</option>
                ) : null}
              </select>
              <div className="flex overflow-hidden rounded-md border border-[var(--border)] text-xs" role="group" aria-label="Permission mode">
                {(["prompt", "auto"] as const).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    onClick={() => void patchActive({ permissionMode: mode })}
                    className={`px-2 py-1 transition ${
                      activeThread.permissionMode === mode
                        ? "bg-[var(--surface-selected)] font-medium text-[var(--foreground)]"
                        : "bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]"
                    }`}
                    title={mode === "prompt" ? "Ask before tools" : "Auto-approve tools"}
                  >
                    {mode === "prompt" ? "Ask" : "Auto"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setExpandThoughts((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition ${
                  expandThoughts
                    ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "border-[var(--border)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]"
                }`}
                title="Keep all thought blocks expanded"
              >
                <SparklesIcon width={12} height={12} />
                <span>Thoughts</span>
              </button>
              {activeProject ? (
                <span className="hidden max-w-[200px] items-center gap-1 truncate rounded-md bg-[var(--muted)] px-2 py-1 font-mono text-[11px] text-[var(--file-accent)] xl:inline-flex" title={activeProject.rootPath}>
                  <FolderIcon width={12} height={12} className="shrink-0" />
                  <span className="truncate">{activeProject.name}</span>
                </span>
              ) : null}
              <span
                className={`inline-flex items-center gap-1 text-[11px] ${wsState === "open" ? "text-[var(--success)]" : "text-[var(--warning-text)]"}`}
                title={`WebSocket: ${wsState}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${wsState === "open" ? "bg-[var(--success)]" : "bg-[var(--warning)]"}`} />
                <span>{wsState}</span>
              </span>
            </header>

            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6">
              <div className="mx-auto max-w-3xl space-y-3.5">
                {timeline.length === 0 ? (
                  <div className="py-12 text-center text-sm text-[var(--subtle-foreground)]">
                    No messages yet. Send the first prompt below.
                  </div>
                ) : null}
                {timeline.map((item) => (
                  <TimelineRow
                    key={item.key}
                    item={item}
                    expandThoughts={expandThoughts}
                    onPermission={async (reqId, decision) => { await api.permission(activeThread.id, reqId, decision); }}
                  />
                ))}
              </div>
            </div>

            <div className="border-t border-[var(--border-hairline)] bg-[var(--canvas)] px-4 py-3">
              <div className="mx-auto max-w-3xl">
                <div className="flex items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 shadow-xs transition focus-within:border-[var(--ring)]">
                  <textarea
                    value={composer}
                    onChange={(e) => setComposer(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
                    rows={Math.min(6, Math.max(1, composer.split("\n").length))}
                    placeholder="Message… (Enter to send, Shift+Enter for newline)"
                    className="flex-1 resize-none bg-transparent px-2 py-1 text-sm text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none"
                  />
                  {isRunning ? (
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--destructive)] text-[var(--destructive-foreground)] transition hover:opacity-90"
                      onClick={() => { void api.cancel(activeThread.id).then(refreshAll); }}
                      title="Stop"
                      aria-label="Stop"
                    >
                      <SquareIcon width={13} height={13} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] transition hover:opacity-90 disabled:opacity-35"
                      disabled={!composer.trim()}
                      onClick={() => void send()}
                      title="Send"
                      aria-label="Send"
                    >
                      <ArrowUpIcon width={15} height={15} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-[var(--muted-foreground)]">
            <div className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]">
              <BrandMark className="text-[var(--primary)]" width={20} height={20} />
              <span>Noodlecup</span>
            </div>
            {profiles.length === 0 ? (
              <>
                <p className="text-sm">Add a provider account or API key first to get started.</p>
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] transition hover:opacity-90"
                  onClick={() => setView("providers")}
                >
                  <SlidersIcon width={14} height={14} />
                  <span>Providers &amp; Accounts</span>
                </button>
              </>
            ) : projects.length === 0 ? (
              <>
                <p className="text-sm text-[var(--foreground)]">
                  Your profile is ready ({profiles.find((p) => p.status === "ready")?.name ?? profiles[0]?.name}). Add a project folder to start chatting:
                </p>
                <div className="w-full max-w-sm">
                  <AddProjectForm onDone={handleCreateProject} />
                </div>
                <button type="button" className="text-xs text-[var(--muted-foreground)] underline underline-offset-2 hover:text-[var(--foreground)]" onClick={() => setView("providers")}>
                  Manage Providers &amp; Accounts
                </button>
              </>
            ) : (
              <>
                <p className="text-sm">Select a thread or start a new one.</p>
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-2 text-sm font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
                  onClick={() => void newThread()}
                >
                  <PlusIcon width={14} height={14} />
                  <span>New Thread</span>
                </button>
                <button type="button" className="text-xs underline underline-offset-2 hover:text-[var(--foreground)]" onClick={() => setView("providers")}>
                  Providers &amp; Accounts
                </button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function TimelineRow({
  item,
  expandThoughts,
  onPermission,
}: {
  item: TimelineItem;
  expandThoughts: boolean;
  onPermission: (reqId: string, d: "allow" | "deny") => Promise<void>;
}) {
  switch (item.kind) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl border border-[var(--border-hairline)] bg-[var(--secondary)] px-4 py-2 text-[14px] leading-relaxed text-[var(--foreground)]">
            {item.text}
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className="max-w-full text-[var(--foreground)]">
          <Markdown text={item.text || "…"} />
          {item.streaming ? <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-[var(--primary)] align-middle" /> : null}
        </div>
      );
    case "thinking":
      return <ThoughtBlock text={item.text} streaming={item.streaming} forceOpen={expandThoughts} />;
    case "tool":
      return <ToolRow item={item} />;
    case "permission":
      if (item.decision) {
        return (
          <div className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1.5 text-xs text-[var(--readback-foreground)]">
            <ShieldAlertIcon width={13} height={13} className="shrink-0 opacity-65" />
            <span className="min-w-0 flex-1 truncate font-mono">{item.title}</span>
            <span className={`shrink-0 inline-flex items-center gap-1 ${item.decision === "allow" ? "text-[var(--success)]" : "text-[var(--destructive-text)]"}`}>
              {item.decision === "allow" ? <CheckIcon width={12} height={12} /> : <XIcon width={12} height={12} />}
              {item.decision === "allow" ? "allowed" : "denied"}
            </span>
          </div>
        );
      }
      return (
        <div className="rounded-[var(--radius)] border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-3.5 py-2.5">
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--warning-text)]">
            <ShieldAlertIcon width={15} height={15} className="shrink-0" />
            <span>{item.title}</span>
          </div>
          {item.description ? <div className="mt-1 text-xs text-[var(--muted-foreground)]">{item.description}</div> : null}
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-[var(--success)] px-3 py-1 text-xs font-medium text-white transition hover:opacity-90"
              onClick={() => void onPermission(item.requestId, "allow")}
            >
              <CheckIcon width={12} height={12} />Allow
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-[var(--destructive)] px-3 py-1 text-xs font-medium text-[var(--destructive-foreground)] transition hover:opacity-90"
              onClick={() => void onPermission(item.requestId, "deny")}
            >
              <XIcon width={12} height={12} />Deny
            </button>
          </div>
        </div>
      );
    case "error":
      return (
        <div className="flex items-start gap-2 rounded-[var(--radius)] border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-3.5 py-2.5 text-sm text-[var(--destructive-text)]">
          <AlertTriangleIcon width={15} height={15} className="mt-0.5 shrink-0" />
          <span>{item.message}</span>
        </div>
      );
  }
}

function AddProjectForm({ onDone, onCancel }: { onDone: (name: string, rootPath: string) => Promise<void>; onCancel?: () => void }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const submit = async () => {
    if (!name.trim() || !path.trim() || busy) return;
    setBusy(true); setFormError(null);
    try { await onDone(name.trim(), path.trim()); setName(""); setPath(""); }
    catch (e: any) { setFormError(String(e?.message ?? e)); }
    finally { setBusy(false); }
  };
  return (
    <form
      className="mb-2 space-y-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      <input
        className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--canvas)] px-2.5 py-1.5 text-xs text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none focus:border-[var(--ring)]"
        placeholder="Project name (e.g. noodlecup)"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none focus:border-[var(--ring)]"
        placeholder="/absolute/path/to/project"
        value={path}
        onChange={(e) => setPath(e.target.value)}
      />
      {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded-md bg-[var(--primary)] px-2.5 py-1 text-xs font-medium text-[var(--primary-foreground)] transition hover:opacity-90 disabled:opacity-40"
          disabled={busy || !name.trim() || !path.trim()}
        >
          {busy ? "Creating…" : "Create project"}
        </button>
        {onCancel ? (
          <button
            type="button"
            className="rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)]"
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

// ---------- Providers & Accounts ----------
function ProvidersView({
  harnesses,
  profiles,
  secretBackend,
  notice,
  onDismissNotice,
  onBack,
  onChanged,
  theme,
  onToggleTheme,
}: {
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  secretBackend: string;
  notice?: string | null;
  onDismissNotice?: () => void;
  onBack: () => void;
  onChanged: () => Promise<void>;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  const [wizard, setWizard] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setMsg(null);
    try { await fn(); await onChanged(); } catch (e: any) { setMsg(`${label}: ${String(e?.message ?? e)}`); }
    finally { setBusy(null); }
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--canvas)] text-[var(--foreground)]">
      <div className="mx-auto w-full max-w-4xl p-6">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <SlidersIcon width={18} height={18} className="text-[var(--primary)]" />
            <h1 className="text-lg font-semibold tracking-tight">Providers &amp; Accounts</h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-md border border-[var(--border)] p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
              onClick={onToggleTheme}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            >
              {theme === "dark" ? <SunIcon width={14} height={14} /> : <MoonIcon width={14} height={14} />}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-sm transition hover:bg-[var(--state-hover)]"
              onClick={onBack}
            >
              <ArrowLeftIcon width={14} height={14} />
              <span>Back to chat</span>
            </button>
          </div>
        </div>
        <p className="mb-4 text-xs text-[var(--muted-foreground)]">
          API keys are stored only in the server SecretStore ({secretBackend || "…"}) — never in SQLite or logs. Each profile is an isolated instance.
        </p>
        {notice ? (
          <div className="mb-3 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-3 py-2 text-sm text-[var(--warning-text)]">
            <AlertTriangleIcon width={14} height={14} className="shrink-0" />
            <span className="flex-1">{notice}</span>
            {onDismissNotice ? <button type="button" className="text-xs underline" onClick={onDismissNotice}>dismiss</button> : null}
          </div>
        ) : null}
        {msg ? (
          <div className="mb-3 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-3 py-2 text-sm text-[var(--destructive-text)]">
            <AlertTriangleIcon width={14} height={14} className="shrink-0" />
            <span>{msg}</span>
          </div>
        ) : null}

        <div className="mb-6 grid gap-3 md:grid-cols-3">
          {harnesses.map((h) => (
            <div key={h.harnessId} className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-4">
              <div className="font-medium text-[var(--foreground)]">{h.displayName}</div>
              <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                {profiles.filter((p) => p.harnessId === h.harnessId).length} profile(s) · {h.authMethods.map((m) => m.label).join(", ")}
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          className="mb-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-[var(--primary-foreground)] transition hover:opacity-90"
          onClick={() => setWizard(true)}
        >
          <PlusIcon width={14} height={14} />
          <span>Add Account / Key</span>
        </button>

        <div className="space-y-2.5">
          {profiles.map((p) => {
            const q = parseQuota(p);
            return (
              <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3.5">
                <StatusDot status={p.status === "ready" ? "idle" : p.status === "error" ? "error" : "running"} />
                <div className="min-w-[180px] flex-1">
                  <div className="text-sm font-medium text-[var(--foreground)]">
                    {p.name} <span className="text-xs font-normal text-[var(--subtle-foreground)]">({p.harnessId} · {p.authMethod})</span>
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)]">
                    {[p.accountLabel, p.planLabel, q ? `quota ${q.usedPct}% used` : null, p.defaultModel ? `model: ${p.defaultModel}` : null, `status: ${p.status}`].filter(Boolean).join(" · ")}
                  </div>
                  {q?.summary ? <div className="mt-0.5 text-[11px] text-[var(--subtle-foreground)]">{q.summary}</div> : null}
                </div>
                <button
                  type="button"
                  className={`inline-flex items-center gap-1 ${controlCls} disabled:opacity-40`}
                  disabled={busy !== null}
                  onClick={() => void act("refresh", async () => {
                    const d = await api.discover(p.id);
                    if (d.error) setMsg(`${p.name}: ${d.error}`);
                  })}
                >
                  <RefreshIcon width={12} height={12} />Refresh
                </button>
                <button
                  type="button"
                  className={`${controlCls} disabled:opacity-40`}
                  disabled={busy !== null}
                  onClick={() => void act("reauth", async () => {
                    const { loginId } = await api.startLogin(p.id, true);
                    setMsg(`Login started (${loginId}). Use “+ Add Account / Key” OAuth flow to view the sign-in URL inline.`);
                  })}
                >
                  Re-auth
                </button>
                <DefaultModelEditor profile={p} onChanged={onChanged} />
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1 text-xs text-[var(--destructive-text)] transition hover:opacity-80 disabled:opacity-40"
                  disabled={busy !== null}
                  onClick={() => void act("delete", async () => {
                    try {
                      await api.deleteProfile(p.id);
                    } catch (e: unknown) {
                      if (e instanceof ApiError && e.status === 409) {
                        const count = typeof e.json?.threadCount === "number" ? e.json.threadCount : 0;
                        const confirmed = window.confirm(
                          `Profile "${p.name}" is used by ${count || "one or more"} thread(s).\n\nDelete this profile AND its thread history?`,
                        );
                        if (confirmed) await api.deleteProfile(p.id, true);
                        return;
                      }
                      throw e;
                    }
                  })}
                >
                  <TrashIcon width={12} height={12} />Delete
                </button>
              </div>
            );
          })}
          {profiles.length === 0 ? <div className="text-sm text-[var(--subtle-foreground)]">No profiles yet.</div> : null}
        </div>

        {wizard ? <AddAccountWizard harnesses={harnesses} onClose={() => setWizard(false)} onDone={async () => { setWizard(false); await onChanged(); }} /> : null}
      </div>
    </div>
  );
}

function DefaultModelEditor({ profile, onChanged }: { profile: ProfileRecord; onChanged: () => Promise<void> }) {
  const [models, setModels] = useState<Array<{ id: string; label: string }>>([]);
  useEffect(() => { void api.discover(profile.id).then((d) => setModels(d.models)).catch(() => {}); }, [profile.id]);
  return (
    <select
      aria-label={`Default model for ${profile.name}`}
      value={profile.defaultModel ?? ""}
      onChange={(e) => { void api.patchProfile(profile.id, { defaultModel: e.target.value || null }).then(onChanged); }}
      className={`max-w-[180px] ${controlCls}`}
    >
      <option value="">Default model…</option>
      {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      {profile.defaultModel && !models.some((m) => m.id === profile.defaultModel) ? (
        <option value={profile.defaultModel}>{profile.defaultModel}</option>
      ) : null}
    </select>
  );
}

function AddAccountWizard({ harnesses, onClose, onDone }: { harnesses: HarnessInfo[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [step, setStep] = useState(1);
  const [harnessId, setHarnessId] = useState(harnesses[0]?.harnessId ?? "pi");
  const harness = harnesses.find((h) => h.harnessId === harnessId) ?? harnesses[0];
  const [authId, setAuthId] = useState<string>("");
  const authMethod = harness?.authMethods.find((m) => m.id === authId) ?? harness?.authMethods[0];
  const [name, setName] = useState("");
  const [envVarName, setEnvVarName] = useState<string>("");
  const [secret, setSecret] = useState("");
  const [noBrowser, setNoBrowser] = useState(true);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [loginExit, setLoginExit] = useState<number | null>(null);
  const [loginLog, setLoginLog] = useState<string[]>([]);
  const [authCode, setAuthCode] = useState("");
  const [result, setResult] = useState<ProfileDiscovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => { setAuthId(""); setEnvVarName(""); }, [harnessId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e: any) { setError(String(e?.message ?? e)); } finally { setBusy(false); }
  };

  const createProfile = async (): Promise<string> => {
    if (createdId) return createdId;
    const kind = authMethod?.kind === "api_key" ? "api_key" : "oauth_cli";
    const prof = await api.createProfile({
      harnessId: harnessId as ProfileRecord["harnessId"],
      name: name.trim(),
      authMethod: kind,
      ...(kind === "api_key" ? { envVarName: envVarName || authMethod?.envVarOptions?.[0] } : {}),
    });
    setCreatedId(prof.id);
    return prof.id;
  };

  const discoverProfile = async (id: string) => {
    const d = await api.discover(id);
    setResult(d);
    setStep(5);
  };

  const finishDiscover = async () => {
    if (!createdId) return;
    await discoverProfile(createdId);
  };

  const startInteractiveLogin = async () => {
    const id = await createProfile();
    const { loginId: lid } = await api.startLogin(id, noBrowser);
    setLoginId(lid);
    setLoginExit(null);
    setLoginLog([]);
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "login_subscribe", loginId: lid }));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as { type: string; event?: { type: string; text?: string; url?: string; code?: number } };
        if (m.type === "login_event" && m.event) {
          const e = m.event;
          setLoginLog((cur) => [...cur, e.type === "output" ? (e.text ?? "") : e.type === "url" ? `[url] ${e.url}` : e.type === "exit" ? `[exit ${e.code}]` : `[${e.type}]`]);
          if (e.type === "exit") {
            const code = e.code ?? -1;
            setLoginExit(code);
            if (code === 0) {
              // Sign-in completed: immediately discover instead of letting the
              // user click Test & Discover before the token is written.
              void run(() => discoverProfile(id));
            }
          }
        }
      } catch { /* ignore */ }
    };
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-5 text-[var(--foreground)] shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Add Account / Key</h2>
          <button
            type="button"
            className="rounded-md p-1 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            onClick={() => { try { wsRef.current?.close(); } catch { /* noop */ } onClose(); }}
            aria-label="Close"
          >
            <XIcon width={15} height={15} />
          </button>
        </div>
        <div className="mb-4 flex gap-1">
          {[1, 2, 3, 4, 5].map((s) => (
            <span key={s} className={`rounded-md px-2 py-0.5 text-xs ${step === s ? "bg-[var(--primary)] font-medium text-[var(--primary-foreground)]" : "bg-[var(--muted)] text-[var(--muted-foreground)]"}`}>
              Step {s}
            </span>
          ))}
        </div>
        {error ? (
          <div className="mb-3 rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-3 py-2 text-xs text-[var(--destructive-text)]">
            {error}
          </div>
        ) : null}

        {step === 1 ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">1 · Pick harness</label>
            {harnesses.map((h) => (
              <label key={h.harnessId} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition ${harnessId === h.harnessId ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]" : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]"}`}>
                <input type="radio" name="harness" checked={harnessId === h.harnessId} onChange={() => setHarnessId(h.harnessId)} />
                <span className="text-sm">{h.displayName}</span>
              </label>
            ))}
            <button type="button" className="mt-2 rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-40" disabled={!harness} onClick={() => setStep(2)}>Continue</button>
          </div>
        ) : null}

        {step === 2 && harness ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">2 · Choose auth method</label>
            {harness.authMethods.map((m) => (
              <label key={m.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition ${(authMethod?.id ?? "") === m.id ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]" : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]"}`}>
                <input type="radio" name="auth" checked={(authMethod?.id ?? "") === m.id} onChange={() => setAuthId(m.id)} />
                <span className="text-sm">{m.label}</span>
              </label>
            ))}
            <div className="flex gap-2 pt-2">
              <button type="button" className={controlCls} onClick={() => setStep(1)}>Back</button>
              <button type="button" className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)]" onClick={() => setStep(3)}>Continue</button>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">3 · Name this instance</label>
            <input className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:border-[var(--ring)]" placeholder="e.g. pi-work, agy-personal" value={name} onChange={(e) => setName(e.target.value)} />
            <div className="flex gap-2 pt-2">
              <button type="button" className={controlCls} onClick={() => setStep(2)}>Back</button>
              <button type="button" className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-40" disabled={!name.trim()} onClick={() => setStep(4)}>Continue</button>
            </div>
          </div>
        ) : null}

        {step === 4 && authMethod ? (
          <div className="space-y-3">
            <label className="text-sm text-[var(--muted-foreground)]">4 · {authMethod.kind === "api_key" ? "Enter API key" : "Sign in interactively"}</label>
            {authMethod.kind === "api_key" ? (
              <>
                <select aria-label="Env var" className={`w-full py-2 ${controlCls}`} value={envVarName} onChange={(e) => setEnvVarName(e.target.value)}>
                  <option value="">Environment variable for this key…</option>
                  {(authMethod.envVarOptions ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <input type="password" className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:border-[var(--ring)]" placeholder="API key (stored in SecretStore only)" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
                <div className="flex gap-2">
                  <button type="button" className={controlCls} onClick={() => setStep(3)}>Back</button>
                  <button type="button" className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-40" disabled={busy || !secret.trim()} onClick={() => void run(async () => {
                    const id = await createProfile();
                    await api.setSecret(id, secret.trim());
                    setSecret("");
                    await finishDiscover();
                  })}>Save key &amp; Test &amp; Discover</button>
                </div>
              </>
            ) : (
              <>
                {authMethod.supportsNoBrowser ? (
                  <label className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <input type="checkbox" checked={noBrowser} onChange={(e) => setNoBrowser(e.target.checked)} />
                    No-browser flow (paste the authorization code below)
                  </label>
                ) : null}
                {!loginId ? (
                  <div className="flex gap-2">
                    <button type="button" className={controlCls} onClick={() => setStep(3)}>Back</button>
                    <button type="button" className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-40" disabled={busy} onClick={() => void run(startInteractiveLogin)}>Start sign-in</button>
                  </div>
                ) : (
                  <>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-xs text-[var(--muted-foreground)]">{loginLog.join("") || "Waiting for login output…"}</pre>
                    {loginExit === null ? (
                      <>
                        <div className="flex gap-2">
                          <input className="flex-1 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1.5 text-sm text-[var(--foreground)] outline-none focus:border-[var(--ring)]" placeholder="Paste authorization code or full callback URL" value={authCode} onChange={(e) => setAuthCode(e.target.value)} />
                          <button type="button" className={`${controlCls} disabled:opacity-40`} disabled={!authCode.trim() || !wsRef.current}
                            onClick={() => { wsRef.current?.send(JSON.stringify({ type: "login_input", loginId, text: authCode.trim() })); setAuthCode(""); }}>Submit code</button>
                        </div>
                        <div className="text-xs text-[var(--muted-foreground)]">Open the URL above, sign in with the Google account for this profile, then paste the authorization code (or full callback URL) here. Discovery runs automatically once the login command exits.</div>
                      </>
                    ) : loginExit !== 0 ? (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--destructive-text)]">
                        <span>Sign-in failed (login command exited with code {loginExit}). Check the output above and try again.</span>
                        <button type="button" className={controlCls} onClick={() => { setLoginId(null); setLoginExit(null); setLoginLog([]); setAuthCode(""); }}>Start over</button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[var(--success)]">Sign-in completed.</span>
                        <button type="button" className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-40" disabled={busy}
                          onClick={() => void run(finishDiscover)}>Test &amp; Discover</button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        ) : null}

        {step === 5 && result ? (
          <div className="space-y-2 text-sm">
            <div className="font-medium">5 · Test &amp; Discover result</div>
            <div className="flex items-center gap-1.5">
              Authenticated:{" "}
              {result.authenticated ? (
                <span className="inline-flex items-center gap-1 text-[var(--success)]"><CheckIcon width={14} height={14} />yes</span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[var(--destructive-text)]"><XIcon width={14} height={14} />no</span>
              )}
            </div>
            {result.accountLabel ? <div>Account: {result.accountLabel}</div> : null}
            {result.planLabel ? <div>Plan: {result.planLabel}</div> : null}
            <div className="text-[var(--muted-foreground)]">Models: {result.models.length ? result.models.map((m) => m.id).join(", ") : "(none discovered)"}</div>
            <div className="text-[var(--muted-foreground)]">Quota: {result.quota ? `${result.quota.usedPct}% used${result.quota.summary ? ` — ${result.quota.summary}` : ""}` : "not exposed by this harness"}</div>
            {result.error ? (
              <div className="rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-3 py-2 text-xs text-[var(--destructive-text)]">
                {result.error}
              </div>
            ) : null}
            <div className="mt-2 flex gap-2">
              {!result.authenticated && authMethod?.kind !== "api_key" ? (
                <button
                  type="button"
                  className={controlCls}
                  onClick={() => { setLoginId(null); setLoginExit(null); setLoginLog([]); setResult(null); setAuthCode(""); setStep(4); }}
                >
                  Retry sign-in
                </button>
              ) : null}
              <button type="button" className="rounded-md bg-[var(--primary)] px-4 py-1.5 font-medium text-[var(--primary-foreground)]" onClick={() => { void onDone(); }}>Done</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
