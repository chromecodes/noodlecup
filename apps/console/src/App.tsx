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
import { api, parseQuota, wsUrl, type HarnessInfo } from "./api.js";

// ---------- timeline folding ----------
type TimelineItem =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string; streaming: boolean }
  | { kind: "thinking"; key: string; text: string }
  | { kind: "tool"; key: string; toolCallId: string; name: string; input?: string; output?: string; error?: string; done: boolean }
  | { kind: "permission"; key: string; requestId: string; title: string; description?: string; decision?: "allow" | "deny" }
  | { kind: "error"; key: string; message: string };

function parsePayload(r: ThreadEventRecord): NormalizedEvent | null {
  try { return JSON.parse(r.payloadJson) as NormalizedEvent; } catch { return null; }
}

function fold(records: ThreadEventRecord[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let currentAssistant: { kind: "assistant"; key: string; text: string; streaming: boolean } | null = null;
  let lastThinking: TimelineItem | null = null;
  for (const r of records) {
    const e = parsePayload(r);
    if (!e) continue;
    switch (e.type) {
      case "user_message":
        currentAssistant = null; lastThinking = null;
        items.push({ kind: "user", key: `s${r.seq}`, text: e.text });
        break;
      case "assistant_delta":
        if (!currentAssistant) {
          currentAssistant = { kind: "assistant", key: `s${r.seq}`, text: "", streaming: true };
          items.push(currentAssistant);
        }
        currentAssistant.text += e.text;
        break;
      case "assistant_message":
        if (currentAssistant) { currentAssistant.text = e.text || currentAssistant.text; currentAssistant.streaming = false; }
        else items.push({ kind: "assistant", key: `s${r.seq}`, text: e.text, streaming: false });
        currentAssistant = null;
        break;
      case "thinking":
        if (lastThinking && lastThinking.kind === "thinking") lastThinking.text += e.text;
        else { lastThinking = { kind: "thinking", key: `s${r.seq}`, text: e.text }; items.push(lastThinking); }
        break;
      case "tool_call":
        items.push({ kind: "tool", key: `s${r.seq}`, toolCallId: e.toolCallId, name: e.name, ...(e.input !== undefined ? { input: JSON.stringify(e.input, null, 2) } : {}), done: false });
        break;
      case "tool_result": {
        const existing = [...items].reverse().find((i): i is Extract<TimelineItem, { kind: "tool" }> => i.kind === "tool" && i.toolCallId === e.toolCallId);
        if (existing) { existing.done = true; if (e.output !== undefined) existing.output = e.output; if (e.error) existing.error = e.error; }
        else items.push({ kind: "tool", key: `s${r.seq}`, toolCallId: e.toolCallId, name: e.name ?? "tool", ...(e.output !== undefined ? { output: e.output } : {}), ...(e.error ? { error: e.error } : {}), done: true });
        break;
      }
      case "permission_request":
        items.push({ kind: "permission", key: `s${r.seq}`, requestId: e.requestId, title: e.title ?? "Permission requested", ...(e.description ? { description: e.description } : {}) });
        break;
      case "permission_response": {
        const existing = [...items].reverse().find((i): i is Extract<TimelineItem, { kind: "permission" }> => i.kind === "permission" && i.requestId === e.requestId);
        if (existing) existing.decision = e.decision;
        break;
      }
      case "error":
        items.push({ kind: "error", key: `s${r.seq}`, message: e.message });
        break;
      case "status":
        break;
    }
  }
  return items;
}

// ---------- small components ----------
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLPreElement>(null);
  return (
    <div className="relative group">
      <button
        className="absolute right-2 top-2 z-10 rounded bg-zinc-700 px-2 py-0.5 text-xs text-zinc-200 opacity-0 group-hover:opacity-100"
        onClick={() => { void navigator.clipboard?.writeText(textRef.current?.innerText ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
      >{copied ? "Copied" : "Copy"}</button>
      <pre ref={textRef}>{children}</pre>
    </div>
  );
}

function Markdown({ text }: { text: string }) {
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ pre: (p) => <CodeBlock>{p.children}</CodeBlock> }}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

function StatusDot({ status }: { status: string }) {
  if (status === "running") return <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-400" title="running" />;
  if (status === "error") return <span className="inline-block h-2 w-2 rounded-full bg-red-500" title="error" />;
  return <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" title="idle" />;
}

function Collapsible({ title, children, defaultOpen = false, tone = "" }: { title: string; children: ReactNode; defaultOpen?: boolean; tone?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`rounded-lg border border-zinc-700/70 bg-zinc-900/60 ${tone}`}>
      <button className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-300" onClick={() => setOpen(!open)}>
        <span>{open ? "▾" : "▸"}</span><span className="font-medium">{title}</span>
      </button>
      {open ? <div className="px-3 pb-2 text-sm text-zinc-300">{children}</div> : null}
    </div>
  );
}

function quotaBadge(p: ProfileRecord): string | null {
  const q = parseQuota(p);
  if (q) return `${q.usedPct}% used`;
  return p.planLabel ?? null;
}

// ---------- main app ----------
export function App() {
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

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const activeProfile = profiles.find((p) => p.id === activeThread?.profileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeThread?.projectId) ?? null;
  const timeline = useMemo(() => fold(records), [records]);
  const isRunning = activeThread?.status === "running";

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
        harnesses={harnesses} profiles={profiles} secretBackend={secretBackend}
        notice={error} onDismissNotice={() => setError(null)}
        onBack={() => setView("chat")} onChanged={refreshAll}
      />
    );
  }

  return (
    <div className="flex h-full">
      {/* Sidebar */}
      {!collapsed ? (
        <aside className="flex w-[260px] shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
          <div className="flex items-center justify-between px-3 py-3">
            <span className="font-semibold tracking-tight">🍜 Noodlecup</span>
            <button className="rounded px-2 text-zinc-400 hover:bg-zinc-800" onClick={() => setCollapsed(true)} title="Collapse sidebar">‹</button>
          </div>
          <div className="px-3 pb-2">
            <button className="w-full rounded-lg bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700" onClick={() => void newThread()}>+ New Thread</button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            <div className="flex items-center justify-between px-1 py-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Projects</span>
              <button className="text-xs text-zinc-400 hover:text-zinc-100" onClick={() => setAddingProject(!addingProject)}>Add Project</button>
            </div>
            {addingProject ? <AddProjectForm onDone={handleCreateProject} onCancel={() => setAddingProject(false)} /> : null}
            {projects.map((p) => (
              <div key={p.id} className="mb-2">
                <div className="flex items-center justify-between px-1 text-xs text-zinc-400">
                  <span className="truncate font-medium text-zinc-300" title={p.rootPath}>{p.name}</span>
                  <button className="hover:text-red-400" title="Delete project" onClick={() => { void api.deleteProject(p.id).then(refreshAll); }}>×</button>
                </div>
                {threads.filter((t) => t.projectId === p.id).map((t) => {
                  const prof = profiles.find((x) => x.id === t.profileId);
                  return (
                    <button key={t.id} onClick={() => setActiveThreadId(t.id)}
                      className={`mt-0.5 flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm ${t.id === activeThreadId ? "bg-zinc-800 text-zinc-50" : "text-zinc-300 hover:bg-zinc-900"}`}>
                      <StatusDot status={t.status} />
                      <span className="flex-1 truncate">{t.title}</span>
                      {prof ? <span className="rounded bg-zinc-700 px-1 text-[10px] text-zinc-200">{prof.harnessId}</span> : null}
                    </button>
                  );
                })}
                {threads.filter((t) => t.projectId === p.id).length === 0 ? <div className="px-2 text-xs text-zinc-600">No threads</div> : null}
              </div>
            ))}
            {projects.length === 0 ? <div className="px-2 text-xs text-zinc-500">No projects yet. Use “Add Project”.</div> : null}
          </div>
          <button className="border-t border-zinc-800 px-3 py-2.5 text-left text-sm text-zinc-300 hover:bg-zinc-900" onClick={() => setView("providers")}>
            Providers &amp; Accounts
            {secretBackend ? <span className="ml-2 rounded bg-zinc-800 px-1 text-[10px] text-zinc-400">secrets: {secretBackend}</span> : null}
          </button>
        </aside>
      ) : (
        <div className="flex w-8 shrink-0 flex-col items-center border-r border-zinc-800 bg-zinc-950 py-3">
          <button className="rounded px-1 text-zinc-400 hover:bg-zinc-800" onClick={() => setCollapsed(false)} title="Expand sidebar">›</button>
        </div>
      )}

      {/* Main */}
      <main className="flex min-w-0 flex-1 flex-col bg-[#0b0e14]">
        {error ? <div className="border-b border-red-900 bg-red-950/60 px-4 py-1.5 text-xs text-red-200">{error} <button className="ml-2 underline" onClick={() => setError(null)}>dismiss</button></div> : null}
        {activeThread ? (
          <>
            <header className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2">
              <input
                key={activeThread.id}
                defaultValue={activeThread.title}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== activeThread.title) void patchActive({ title: v }); }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className="min-w-[140px] flex-1 rounded bg-transparent px-1 py-1 text-sm font-medium outline-none hover:bg-zinc-900 focus:bg-zinc-900"
                title="Thread title"
              />
              <select
                aria-label="Profile"
                value={activeThread.profileId}
                onChange={(e) => { const pid = e.target.value; const prof = profiles.find((p) => p.id === pid); void patchActive({ profileId: pid, ...(prof?.defaultModel ? { model: prof.defaultModel } : {}) }); }}
                className="max-w-[260px] rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs"
              >
                {harnesses.map((h) => (
                  <optgroup key={h.harnessId} label={h.displayName}>
                    {profiles.filter((p) => p.harnessId === h.harnessId).map((p) => {
                      const qb = quotaBadge(p);
                      return <option key={p.id} value={p.id}>{p.name}{p.accountLabel ? ` · ${p.accountLabel}` : ""}{p.planLabel ? ` · ${p.planLabel}` : ""}{qb ? ` · ${qb}` : ""} · {p.status}</option>;
                    })}
                  </optgroup>
                ))}
              </select>
              <select
                aria-label="Model"
                value={activeThread.model ?? ""}
                onChange={(e) => void patchActive({ model: e.target.value || null })}
                className="max-w-[240px] rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs"
              >
                <option value="">{activeProfile?.defaultModel ? `Profile default (${activeProfile.defaultModel})` : "Profile default model"}</option>
                {modelsForActive.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                {activeThread.model && !modelsForActive.some((m) => m.id === activeThread.model) ? <option value={activeThread.model}>{activeThread.model}</option> : null}
              </select>
              <div className="flex overflow-hidden rounded border border-zinc-700 text-xs" role="group" aria-label="Permission mode">
                {(["prompt", "auto"] as const).map((mode) => (
                  <button key={mode} onClick={() => void patchActive({ permissionMode: mode })}
                    className={`px-2 py-1 ${activeThread.permissionMode === mode ? "bg-zinc-700 text-white" : "bg-zinc-900 text-zinc-400"}`}
                    title={mode === "prompt" ? "Ask before tools" : "Auto-approve tools"}>{mode === "prompt" ? "Ask" : "Auto"}</button>
                ))}
              </div>
              {activeProject ? <span className="max-w-[220px] truncate rounded bg-zinc-900 px-2 py-1 text-xs text-zinc-400" title={activeProject.rootPath}>📁 {activeProject.rootPath}</span> : null}
              <span className={`flex items-center gap-1 text-xs ${wsState === "open" ? "text-emerald-400" : "text-amber-400"}`}>
                <span className={`h-2 w-2 rounded-full ${wsState === "open" ? "bg-emerald-400" : "bg-amber-400"}`} />{wsState}
              </span>
            </header>

            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {timeline.length === 0 ? <div className="text-sm text-zinc-500">No messages yet. Send the first prompt below.</div> : null}
              {timeline.map((item) => <TimelineRow key={item.key} item={item} threadId={activeThread.id} onPermission={async (reqId, decision) => { await api.permission(activeThread.id, reqId, decision); }} />)}
            </div>

            <div className="border-t border-zinc-800 p-3">
              <div className="flex items-end gap-2">
                <textarea
                  value={composer}
                  onChange={(e) => setComposer(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
                  rows={Math.min(6, Math.max(1, composer.split("\n").length))}
                  placeholder="Message… (Enter to send, Shift+Enter for newline)"
                  className="flex-1 resize-none rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-500"
                />
                {isRunning ? (
                  <button className="rounded-xl bg-red-700 px-4 py-2 text-sm font-medium hover:bg-red-600" onClick={() => { void api.cancel(activeThread.id).then(refreshAll); }}>Stop</button>
                ) : (
                  <button className="rounded-xl bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-40" disabled={!composer.trim()} onClick={() => void send()}>Send</button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-zinc-400">
            <div className="text-lg">🍜 Noodlecup</div>
            {profiles.length === 0 ? (
              <>
                <p className="text-sm">Add a provider account or API key first to get started.</p>
                <button className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white" onClick={() => setView("providers")}>Providers &amp; Accounts</button>
              </>
            ) : projects.length === 0 ? (
              <>
                <p className="text-sm text-zinc-300">Your profile is ready ({profiles.find((p) => p.status === "ready")?.name ?? profiles[0]?.name}). Add a project folder to start chatting:</p>
                <div className="w-full max-w-sm">
                  <AddProjectForm onDone={handleCreateProject} />
                </div>
                <button className="text-xs underline" onClick={() => setView("providers")}>Manage Providers &amp; Accounts</button>
              </>
            ) : (
              <>
                <p className="text-sm">Select a thread or start a new one.</p>
                <button className="rounded-lg bg-zinc-800 px-4 py-2 text-sm hover:bg-zinc-700" onClick={() => void newThread()}>+ New Thread</button>
                <button className="text-sm underline" onClick={() => setView("providers")}>Providers &amp; Accounts</button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function TimelineRow({ item, threadId, onPermission }: { item: TimelineItem; threadId: string; onPermission: (reqId: string, d: "allow" | "deny") => Promise<void> }) {
  void threadId;
  switch (item.kind) {
    case "user":
      return <div className="flex justify-end"><div className="max-w-[75%] whitespace-pre-wrap rounded-2xl bg-zinc-800 px-4 py-2 text-sm">{item.text}</div></div>;
    case "assistant":
      return <div className="max-w-[85%] text-sm leading-relaxed text-zinc-100"><Markdown text={item.text || "…"} />{item.streaming ? <span className="animate-pulse text-zinc-500">▍</span> : null}</div>;
    case "thinking":
      return <Collapsible title="Thinking"><div className="whitespace-pre-wrap text-zinc-400 italic">{item.text}</div></Collapsible>;
    case "tool":
      return (
        <Collapsible title={`🔧 ${item.name} ${item.done ? (item.error ? "— error" : "— done") : "— running…"}`}>
          {item.input ? <><div className="mb-1 text-xs uppercase text-zinc-500">Input</div><pre className="mb-2 overflow-x-auto rounded bg-black/40 p-2 text-xs">{item.input}</pre></> : null}
          {item.output ? <><div className="mb-1 text-xs uppercase text-zinc-500">Output</div><pre className="overflow-x-auto whitespace-pre-wrap rounded bg-black/40 p-2 text-xs">{item.output}</pre></> : null}
          {item.error ? <div className="text-red-300">Error: {item.error}</div> : null}
        </Collapsible>
      );
    case "permission":
      return (
        <div className="rounded-lg border border-amber-700/70 bg-amber-950/40 px-3 py-2">
          <div className="text-sm font-medium text-amber-200">{item.title}</div>
          {item.description ? <div className="text-xs text-amber-100/80">{item.description}</div> : null}
          {item.decision ? <div className="mt-1 text-xs text-zinc-300">Decision: {item.decision}</div> : (
            <div className="mt-2 flex gap-2">
              <button className="rounded bg-emerald-700 px-3 py-1 text-xs hover:bg-emerald-600" onClick={() => void onPermission(item.requestId, "allow")}>Allow</button>
              <button className="rounded bg-red-800 px-3 py-1 text-xs hover:bg-red-700" onClick={() => void onPermission(item.requestId, "deny")}>Deny</button>
            </div>
          )}
        </div>
      );
    case "error":
      return <div className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200">⚠ {item.message}</div>;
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
    <form className="mb-2 space-y-2 rounded-lg border border-zinc-800 bg-zinc-900 p-2.5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <input className="w-full rounded bg-zinc-800 px-2 py-1.5 text-xs text-zinc-100 outline-none focus:ring-1 focus:ring-zinc-500" placeholder="Project name (e.g. noodlecup)" value={name} onChange={(e) => setName(e.target.value)} />
      <input className="w-full rounded bg-zinc-800 px-2 py-1.5 text-xs text-zinc-100 outline-none focus:ring-1 focus:ring-zinc-500" placeholder="/absolute/path/to/project" value={path} onChange={(e) => setPath(e.target.value)} />
      {formError ? <div className="text-xs text-red-300">{formError}</div> : null}
      <div className="flex gap-2">
        <button type="submit" className="rounded bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-900 hover:bg-white disabled:opacity-40" disabled={busy || !name.trim() || !path.trim()}>{busy ? "Creating…" : "Create project"}</button>
        {onCancel ? <button type="button" className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700" onClick={onCancel}>Cancel</button> : null}
      </div>
    </form>
  );
}

// ---------- Providers & Accounts ----------
function ProvidersView({ harnesses, profiles, secretBackend, notice, onDismissNotice, onBack, onChanged }: {
  harnesses: HarnessInfo[]; profiles: ProfileRecord[]; secretBackend: string;
  notice?: string | null; onDismissNotice?: () => void;
  onBack: () => void; onChanged: () => Promise<void>;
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
    <div className="mx-auto h-full w-full max-w-5xl overflow-y-auto p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Providers &amp; Accounts</h1>
        <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm hover:bg-zinc-700" onClick={onBack}>← Back to chat</button>
      </div>
      <p className="mb-4 text-xs text-zinc-500">API keys are stored only in the server SecretStore ({secretBackend || "…"}) — never in SQLite or logs. Each profile is an isolated instance.</p>
      {notice ? <div className="mb-3 rounded border border-amber-700 bg-amber-950/50 px-3 py-2 text-sm text-amber-200">{notice}{onDismissNotice ? <button className="ml-2 underline text-xs" onClick={onDismissNotice}>dismiss</button> : null}</div> : null}
      {msg ? <div className="mb-3 rounded border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200">{msg}</div> : null}

      <div className="mb-6 grid gap-3 md:grid-cols-3">
        {harnesses.map((h) => (
          <div key={h.harnessId} className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
            <div className="font-medium">{h.displayName}</div>
            <div className="text-xs text-zinc-500">{profiles.filter((p) => p.harnessId === h.harnessId).length} profile(s) · {h.authMethods.map((m) => m.label).join(", ")}</div>
          </div>
        ))}
      </div>

      <button className="mb-4 rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white" onClick={() => setWizard(true)}>+ Add Account / Key</button>

      <div className="space-y-3">
        {profiles.map((p) => {
          const q = parseQuota(p);
          return (
            <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3">
              <StatusDot status={p.status === "ready" ? "idle" : p.status === "error" ? "error" : "running"} />
              <div className="min-w-[180px] flex-1">
                <div className="text-sm font-medium">{p.name} <span className="text-xs text-zinc-500">({p.harnessId} · {p.authMethod})</span></div>
                <div className="text-xs text-zinc-500">
                  {[p.accountLabel, p.planLabel, q ? `quota ${q.usedPct}% used` : null, p.defaultModel ? `model: ${p.defaultModel}` : null, `status: ${p.status}`].filter(Boolean).join(" · ")}
                </div>
                {q?.summary ? <div className="text-[11px] text-zinc-600">{q.summary}</div> : null}
              </div>
              <button className="rounded bg-zinc-800 px-2 py-1 text-xs hover:bg-zinc-700 disabled:opacity-40" disabled={busy !== null}
                onClick={() => void act("refresh", async () => { await api.discover(p.id); })}>Refresh</button>
              <button className="rounded bg-zinc-800 px-2 py-1 text-xs hover:bg-zinc-700 disabled:opacity-40" disabled={busy !== null}
                onClick={() => void act("reauth", async () => { const { loginId } = await api.startLogin(p.id, true); setMsg(`Login started (${loginId}). Use “+ Add Account / Key” OAuth flow or watch server logs for the sign-in URL… actually open the login via re-auth again in wizard to see output inline.`); })}>Re-auth</button>
              <DefaultModelEditor profile={p} onChanged={onChanged} />
              <button className="rounded bg-red-900/70 px-2 py-1 text-xs hover:bg-red-800 disabled:opacity-40" disabled={busy !== null}
                onClick={() => void act("delete", async () => { await api.deleteProfile(p.id); })}>Delete</button>
            </div>
          );
        })}
        {profiles.length === 0 ? <div className="text-sm text-zinc-500">No profiles yet.</div> : null}
      </div>

      {wizard ? <AddAccountWizard harnesses={harnesses} onClose={() => setWizard(false)} onDone={async () => { setWizard(false); await onChanged(); }} /> : null}
    </div>
  );
}

function DefaultModelEditor({ profile, onChanged }: { profile: ProfileRecord; onChanged: () => Promise<void> }) {
  const [models, setModels] = useState<Array<{ id: string; label: string }>>([]);
  useEffect(() => { void api.discover(profile.id).then((d) => setModels(d.models)).catch(() => {}); }, [profile.id]);
  return (
    <select aria-label={`Default model for ${profile.name}`} value={profile.defaultModel ?? ""}
      onChange={(e) => { void api.patchProfile(profile.id, { defaultModel: e.target.value || null }).then(onChanged); }}
      className="max-w-[180px] rounded bg-zinc-800 px-2 py-1 text-xs">
      <option value="">Default model…</option>
      {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      {profile.defaultModel && !models.some((m) => m.id === profile.defaultModel) ? <option value={profile.defaultModel}>{profile.defaultModel}</option> : null}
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
      harnessId: harnessId as ProfileRecord["harnessId"], name: name.trim(),
      authMethod: kind, ...(kind === "api_key" ? { envVarName: envVarName || authMethod?.envVarOptions?.[0] } : {}),
    });
    setCreatedId(prof.id);
    return prof.id;
  };

  const startInteractiveLogin = async () => {
    const id = await createProfile();
    const { loginId: lid } = await api.startLogin(id, noBrowser);
    setLoginId(lid);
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
        }
      } catch { /* ignore */ }
    };
  };

  const finishDiscover = async () => {
    const id = createdId;
    if (!id) return;
    const d = await api.discover(id);
    setResult(d);
    setStep(5);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-950 p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Add Account / Key</h2>
          <button className="text-zinc-400 hover:text-white" onClick={() => { try { wsRef.current?.close(); } catch { /* noop */ } onClose(); }}>×</button>
        </div>
        <div className="mb-4 flex gap-1">{[1, 2, 3, 4, 5].map((s) => <span key={s} className={`rounded px-2 py-0.5 text-xs ${step === s ? "bg-zinc-100 text-zinc-900" : "bg-zinc-800 text-zinc-400"}`}>Step {s}</span>)}</div>
        {error ? <div className="mb-3 rounded border border-red-800 bg-red-950/60 px-3 py-2 text-xs text-red-200">{error}</div> : null}

        {step === 1 ? (
          <div className="space-y-2">
            <label className="text-sm text-zinc-300">1 · Pick harness</label>
            {harnesses.map((h) => (
              <label key={h.harnessId} className={`flex cursor-pointer items-center gap-2 rounded border px-3 py-2 ${harnessId === h.harnessId ? "border-zinc-300 bg-zinc-900" : "border-zinc-800"}`}>
                <input type="radio" name="harness" checked={harnessId === h.harnessId} onChange={() => setHarnessId(h.harnessId)} />
                <span className="text-sm">{h.displayName}</span>
              </label>
            ))}
            <button className="mt-2 rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 disabled:opacity-40" disabled={!harness} onClick={() => setStep(2)}>Continue</button>
          </div>
        ) : null}

        {step === 2 && harness ? (
          <div className="space-y-2">
            <label className="text-sm text-zinc-300">2 · Choose auth method</label>
            {harness.authMethods.map((m) => (
              <label key={m.id} className={`flex cursor-pointer items-center gap-2 rounded border px-3 py-2 ${(authMethod?.id ?? "") === m.id ? "border-zinc-300 bg-zinc-900" : "border-zinc-800"}`}>
                <input type="radio" name="auth" checked={(authMethod?.id ?? "") === m.id} onChange={() => setAuthId(m.id)} />
                <span className="text-sm">{m.label}</span>
              </label>
            ))}
            <div className="flex gap-2 pt-2">
              <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm" onClick={() => setStep(1)}>Back</button>
              <button className="rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900" onClick={() => setStep(3)}>Continue</button>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-2">
            <label className="text-sm text-zinc-300">3 · Name this instance</label>
            <input className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm" placeholder="e.g. pi-work, agy-personal" value={name} onChange={(e) => setName(e.target.value)} />
            <div className="flex gap-2 pt-2">
              <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm" onClick={() => setStep(2)}>Back</button>
              <button className="rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 disabled:opacity-40" disabled={!name.trim()} onClick={() => setStep(4)}>Continue</button>
            </div>
          </div>
        ) : null}

        {step === 4 && authMethod ? (
          <div className="space-y-3">
            <label className="text-sm text-zinc-300">4 · {authMethod.kind === "api_key" ? "Enter API key" : "Sign in interactively"}</label>
            {authMethod.kind === "api_key" ? (
              <>
                <select aria-label="Env var" className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-2 text-sm" value={envVarName} onChange={(e) => setEnvVarName(e.target.value)}>
                  <option value="">Environment variable for this key…</option>
                  {(authMethod.envVarOptions ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <input type="password" className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm" placeholder="API key (stored in SecretStore only)" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
                <div className="flex gap-2">
                  <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm" onClick={() => setStep(3)}>Back</button>
                  <button className="rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 disabled:opacity-40" disabled={busy || !secret.trim()} onClick={() => void run(async () => {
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
                  <label className="flex items-center gap-2 text-xs text-zinc-300">
                    <input type="checkbox" checked={noBrowser} onChange={(e) => setNoBrowser(e.target.checked)} />
                    No-browser flow (paste the authorization code below)
                  </label>
                ) : null}
                {!loginId ? (
                  <div className="flex gap-2">
                    <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm" onClick={() => setStep(3)}>Back</button>
                    <button className="rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 disabled:opacity-40" disabled={busy} onClick={() => void run(startInteractiveLogin)}>Start sign-in</button>
                  </div>
                ) : (
                  <>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-black/50 p-2 text-xs text-zinc-300">{loginLog.join("") || "Waiting for login output…"}</pre>
                    <div className="flex gap-2">
                      <input className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm" placeholder="Paste authorization code (if prompted)" value={authCode} onChange={(e) => setAuthCode(e.target.value)} />
                      <button className="rounded bg-zinc-800 px-3 py-1.5 text-sm disabled:opacity-40" disabled={!authCode.trim() || !wsRef.current}
                        onClick={() => { wsRef.current?.send(JSON.stringify({ type: "login_input", loginId, text: authCode.trim() })); setAuthCode(""); }}>Submit code</button>
                    </div>
                    <button className="rounded bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 disabled:opacity-40" disabled={busy}
                      onClick={() => void run(finishDiscover)}>Test &amp; Discover</button>
                  </>
                )}
              </>
            )}
          </div>
        ) : null}

        {step === 5 && result ? (
          <div className="space-y-2 text-sm">
            <div className="font-medium">5 · Test &amp; Discover result</div>
            <div>Authenticated: {result.authenticated ? "✅ yes" : "❌ no"}</div>
            {result.accountLabel ? <div>Account: {result.accountLabel}</div> : null}
            {result.planLabel ? <div>Plan: {result.planLabel}</div> : null}
            <div>Models: {result.models.length ? result.models.map((m) => m.id).join(", ") : "(none discovered)"}</div>
            <div>Quota: {result.quota ? `${result.quota.usedPct}% used${result.quota.summary ? ` — ${result.quota.summary}` : ""}` : "not exposed by this harness"}</div>
            <button className="mt-2 rounded bg-zinc-100 px-4 py-1.5 font-medium text-zinc-900" onClick={() => { void onDone(); }}>Done</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
