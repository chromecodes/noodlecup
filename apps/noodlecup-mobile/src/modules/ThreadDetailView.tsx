import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Folder,
  PanelRight,
  Search,
  Square,
  X,
} from "lucide-react";
import type {
  AttachmentRecord,
  PermissionMode,
  ProfileRecord,
  ProjectRecord,
  ThreadEventRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import { splitSpeechChunks } from "@noodlecup/mobile-core";
import { MobileComposer, type ComposerQueueItem } from "../components/MobileComposer.js";
import type { ModelSelection } from "../components/ModelPickerSheet.js";
import { ThreadRightPanel } from "../components/ThreadRightPanel.js";
import { ThreadTimeline } from "../components/ThreadTimeline.js";
import {
  Banner,
  BottomSheet,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Input,
  ListRow,
} from "../components/ui/primitives.js";
import {
  RELAY_TOO_LARGE_MESSAGE,
  checkRelayAttachmentSize,
  isRelayTooLargeError,
  type PendingAttachmentDraft,
  type ThreadContextInfo,
} from "../lib/threadHelpers.js";
import {
  extractThreadStatus,
  foldTimeline,
  getFallbackThreadError,
  groupTimelineForDisplay,
  mergeThreadEvents,
  relayEventToThreadEventRecord,
} from "../lib/timeline.js";
import { copyText, errorText, rpc } from "../lib/rpc.js";
import { isSlowOrMeteredConnection, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

const LAZY_PAGE_QUERY = "lazy=1&maxResponses=5&maxBytes=65536&maxEvents=100";

interface EventPageMeta {
  events: ThreadEventRecord[];
  hasMore: boolean;
  oldestSeq: number | null;
}

function extractEventPage(page: unknown): EventPageMeta {
  if (Array.isArray(page)) {
    const events = page as ThreadEventRecord[];
    const oldestSeq = events.length > 0 ? Math.min(...events.map((e) => e.seq)) : null;
    return { events, hasMore: false, oldestSeq };
  }
  const obj = page as { events?: unknown; hasMore?: unknown; oldestSeq?: unknown } | null;
  const events = asArray<ThreadEventRecord>(obj?.events);
  const oldestSeq =
    typeof obj?.oldestSeq === "number" && Number.isFinite(obj.oldestSeq)
      ? obj.oldestSeq
      : events.length > 0
        ? Math.min(...events.map((e) => e.seq))
        : null;
  return { events, hasMore: obj?.hasMore === true, oldestSeq };
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function formatErr(e: unknown): string {
  return isRelayTooLargeError(e) ? RELAY_TOO_LARGE_MESSAGE : errorText(e);
}

/**
 * Thread view with full desktop UI parity (`ThreadTimeline` + `MobileComposer` +
 * `ThreadRightPanel` + inline `TimelineSearchBar`).
 * `threadId === null` renders the draft chat: pick optional project/profile/model/effort,
 * show an optimistic user bubble immediately on send, lazily create the thread
 * (`POST /api/threads` -> `POST /api/threads/:id/messages`), and transition
 * seamlessly into live E2EE streaming with zero per-delta RPC storms.
 */
export function ThreadDetailView({
  client,
  connected,
  threadId,
  prefs,
  onPrefs,
  onBack,
  onThreadCreated,
  onOpenThread,
  onEvent,
}: {
  client: RelayClient;
  connected: boolean;
  threadId: string | null;
  prefs: MobilePrefs;
  onPrefs: (p: MobilePrefs) => void;
  onBack: () => void;
  onThreadCreated?: (id: string) => void;
  onOpenThread?: (id: string) => void;
  onEvent?: (e: { kind: string; threadId?: string; seq?: number }) => void;
}) {
  const [thread, setThread] = useState<ThreadRecord | null>(null);
  const [events, setEvents] = useState<ThreadEventRecord[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [oldestSeq, setOldestSeq] = useState<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [initialLoadedFor, setInitialLoadedFor] = useState<string | null>(null);
  const [optimisticUser, setOptimisticUser] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [draftEffort, setDraftEffort] = useState<string | null>(null);
  const [draftPermissionMode, setDraftPermissionMode] = useState<PermissionMode>("prompt");
  const [draftProjectSheetOpen, setDraftProjectSheetOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [contextInfo, setContextInfo] = useState<ThreadContextInfo | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const [queueItems, setQueueItems] = useState<ComposerQueueItem[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentDraft[]>([]);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIdx, setSearchMatchIdx] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const atBottomRef = useRef(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const resyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevStatusRef = useRef<string | null>(null);
  const createdThreadIdRef = useRef<string | null>(null);

  const refreshContext = useCallback(async (tid: string) => {
    if (!connected) return;
    try {
      const ctx = await rpc<ThreadContextInfo>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(tid)}/context`,
      );
      setContextInfo(ctx ?? null);
    } catch {
      /* leave existing contextInfo intact when endpoint is unavailable */
    }
  }, [client, connected]);

  const refreshQueue = useCallback(async (tid: string) => {
    if (!connected) return;
    try {
      const list = await rpc<Array<{ id: string; text: string }>>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(tid)}/queue`,
      );
      setQueueItems(asArray<{ id: string; text: string }>(list).map((q) => ({ id: q.id, text: q.text })));
    } catch {
      /* ignore queue fetch errors silently */
    }
  }, [client, connected]);

  const load = useCallback(async () => {
    if (!connected) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      if (threadId === null) {
        const [p, proj] = await Promise.all([
          rpc<ProfileRecord[]>(client, "GET", "/api/profiles"),
          rpc<ProjectRecord[]>(client, "GET", "/api/projects").catch(() => [] as ProjectRecord[]),
        ]);
        setProfiles(Array.isArray(p) ? p : []);
        setProjects(asArray<ProjectRecord>(proj));
        return;
      }
      const [tList, page, proj, pList] = await Promise.all([
        rpc<ThreadRecord[]>(client, "GET", "/api/threads").catch(() => [] as ThreadRecord[]),
        rpc<unknown>(client, "GET", `/api/threads/${encodeURIComponent(threadId)}/events?${LAZY_PAGE_QUERY}`),
        rpc<ProjectRecord[]>(client, "GET", "/api/projects").catch(() => [] as ProjectRecord[]),
        rpc<ProfileRecord[]>(client, "GET", "/api/profiles").catch(() => [] as ProfileRecord[]),
      ]);
      const found = asArray<ThreadRecord>(tList).find((x) => x.id === threadId) ?? null;
      setThread(found);
      prevStatusRef.current = found?.status ?? null;
      setProjects(asArray<ProjectRecord>(proj));
      setProfiles(asArray<ProfileRecord>(pList));
      const parsedPage = extractEventPage(page);
      setHasMore(parsedPage.hasMore);
      setOldestSeq(parsedPage.oldestSeq);
      setEvents((prev) => {
        const shouldKeep = createdThreadIdRef.current === threadId && prev.length > 0;
        return shouldKeep ? mergeThreadEvents(prev, parsedPage.events) : parsedPage.events;
      });
      if (parsedPage.events.length > 0) setOptimisticUser(null);
      const maxSeq = parsedPage.events.reduce((m, e) => Math.max(m, e.seq), 0);
      if (maxSeq) client.noteSeq(threadId, maxSeq);
      setInitialLoadedFor(threadId);
      void refreshContext(threadId);
      void refreshQueue(threadId);
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setLoading(false);
    }
  }, [client, connected, threadId, refreshContext, refreshQueue]);

  useEffect(() => { void load(); }, [load]);

  const scheduleIncrementalResync = useCallback((tid: string) => {
    if (resyncTimerRef.current) return;
    resyncTimerRef.current = setTimeout(() => {
      resyncTimerRef.current = null;
      const lastSeq = Math.max(
        client.lastSeqForThread(tid),
        eventsRef.current.reduce((m, e) => Math.max(m, e.seq), 0),
      );
      void rpc<unknown>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(tid)}/events?${LAZY_PAGE_QUERY}`,
      ).then((page) => {
        const incoming = extractEventPage(page);
        if (incoming.events.length === 0) return;
        setEvents((prev) => mergeThreadEvents(prev, incoming.events));
        const maxSeq = incoming.events.reduce((m, e) => Math.max(m, e.seq), lastSeq);
        if (maxSeq > 0) client.noteSeq(tid, maxSeq);
      }).catch(() => undefined);
      void refreshQueue(tid);
    }, 350);
  }, [client, refreshQueue]);

  const scheduleThreadRefresh = useCallback((tid: string) => {
    if (titleRefreshTimerRef.current) return;
    titleRefreshTimerRef.current = setTimeout(() => {
      titleRefreshTimerRef.current = null;
      void rpc<ThreadRecord>(client, "GET", `/api/threads/${encodeURIComponent(tid)}`)
        .then((found) => {
          if (found) setThread(found);
        })
        .catch(() => {
          void rpc<ThreadRecord[]>(client, "GET", "/api/threads")
            .then((list) => {
              const found = asArray<ThreadRecord>(list).find((x) => x.id === tid);
              if (found) setThread(found);
            })
            .catch(() => undefined);
        });
      void refreshContext(tid);
      void refreshQueue(tid);
    }, 600);
  }, [client, refreshContext, refreshQueue]);

  const loadEarlier = useCallback(async () => {
    if (!connected || threadId === null || !hasMore || oldestSeq === null || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    try {
      const page = await rpc<unknown>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(threadId)}/events?${LAZY_PAGE_QUERY}&beforeSeq=${oldestSeq}`,
      );
      const parsedPage = extractEventPage(page);
      setHasMore(parsedPage.hasMore);
      setOldestSeq(parsedPage.oldestSeq);
      if (parsedPage.events.length > 0) {
        setEvents((prev) => mergeThreadEvents(prev, parsedPage.events));
        requestAnimationFrame(() => {
          if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
        });
      }
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setLoadingEarlier(false);
    }
  }, [client, connected, threadId, hasMore, oldestSeq, loadingEarlier]);

  // Subscribe ONLY AFTER the initial tail load finishes (and client.noteSeq has
  // recorded the real latest seq) so subscribeThread never fires with sinceSeq=0.
  useEffect(() => {
    if (threadId === null || !connected) return;
    if (initialLoadedFor === threadId) {
      void client.subscribeThread(threadId).catch(() => undefined);
    }
    const off = client.onEvent((e) => {
      if (e.threadId !== threadId) return;
      onEventRef.current?.(e);
      if (e.kind === "resync-required") {
        scheduleIncrementalResync(threadId);
        return;
      }
      const record = relayEventToThreadEventRecord(e);
      if (!record) return;
      setEvents((prev) => mergeThreadEvents(prev, [record]));
      const nextStatus = extractThreadStatus(record);
      if (nextStatus) {
        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = nextStatus;
        setThread((prev) => (prev ? { ...prev, status: nextStatus } : prev));
        if (prevStatus === "running" && nextStatus !== "running") {
          scheduleThreadRefresh(threadId);
        }
      }
    });
    return () => {
      off();
      if (resyncTimerRef.current) { clearTimeout(resyncTimerRef.current); resyncTimerRef.current = null; }
      if (titleRefreshTimerRef.current) { clearTimeout(titleRefreshTimerRef.current); titleRefreshTimerRef.current = null; }
    };
  }, [client, threadId, connected, initialLoadedFor, scheduleIncrementalResync, scheduleThreadRefresh]);

  // Cleanup audio and any pending image preview URLs on unmount.
  useEffect(() => () => {
    audioRef.current?.pause();
    audioRef.current = null;
  }, []);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const running = threadId !== null && thread?.status === "running";
  const draftMode = threadId === null;

  const activeProfileId = useMemo(() => {
    if (threadId !== null) return thread?.profileId ?? null;
    const list = profiles ?? [];
    return list.find((p) => p.id === prefs.lastProfileId)?.id ?? list[0]?.id ?? null;
  }, [threadId, thread?.profileId, profiles, prefs.lastProfileId]);

  const activeProfile = useMemo(
    () => (profiles ?? []).find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId],
  );

  const activeProjectId = threadId === null ? selectedProjectId : (thread?.projectId ?? null);
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  const timelineItems = useMemo(() => foldTimeline(events, running), [events, running]);
  const fallbackThreadError = useMemo(
    () => getFallbackThreadError(thread, timelineItems),
    [thread, timelineItems],
  );
  const displayItems = useMemo(() => groupTimelineForDisplay(timelineItems), [timelineItems]);

  const searchMatchKeys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as string[];
    return displayItems
      .filter((item) => (item.kind === "user" || item.kind === "assistant") && item.text.toLowerCase().includes(q))
      .map((item) => item.key);
  }, [displayItems, searchQuery]);

  const safeMatchIdx = searchMatchKeys.length > 0 ? searchMatchIdx % searchMatchKeys.length : 0;
  const activeMatchKey = searchMatchKeys.length > 0 ? (searchMatchKeys[safeMatchIdx] ?? null) : null;

  // Scroll the active search match into view when navigating prev/next.
  useEffect(() => {
    if (!activeMatchKey) return;
    const container = scrollRef.current;
    if (!container) return;
    const safeKey = activeMatchKey.replace(/"/g, '\\"');
    const target = container.querySelector(`[data-timeline-key="${safeKey}"]`);
    if (target && "scrollIntoView" in target) {
      (target as HTMLElement).scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeMatchKey]);

  const pendingIds = useMemo(
    () => timelineItems
      .filter((i): i is Extract<typeof i, { kind: "permission" }> => i.kind === "permission" && i.decision === undefined)
      .map((i) => i.requestId),
    [timelineItems],
  );

  const lastAssistant = useMemo(
    () => [...timelineItems]
      .reverse()
      .find((i): i is Extract<typeof i, { kind: "assistant" }> => i.kind === "assistant" && i.text.trim().length > 0) ?? null,
    [timelineItems],
  );

  // No scroll hijack: auto-scroll only while the user is already at the bottom.
  const scrollSignal = events.length + (timelineItems.length > 0 && timelineItems[timelineItems.length - 1]?.kind === "assistant"
    ? (timelineItems[timelineItems.length - 1] as { text: string }).text.length
    : 0);
  useEffect(() => {
    if (atBottomRef.current && !searchOpen) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [scrollSignal, optimisticUser, searchOpen]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    atBottomRef.current = atBottom;
    setShowJump(!atBottom);
  }, []);

  const uploadPendingAttachments = async (tid: string, list: PendingAttachmentDraft[]): Promise<string[]> => {
    const ids: string[] = [];
    for (const att of list) {
      const created = await rpc<AttachmentRecord>(
        client,
        "POST",
        `/api/threads/${encodeURIComponent(tid)}/attachments`,
        {
          name: att.name,
          mimeType: att.mimeType,
          dataBase64: att.dataBase64,
        },
      );
      if (created?.id) ids.push(created.id);
    }
    return ids;
  };

  const clearPendingAttachments = (list: PendingAttachmentDraft[]) => {
    for (const att of list) {
      if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
    }
    setPendingAttachments([]);
  };

  const handleAddFiles = async (fileList: FileList) => {
    setError(null);
    const added: PendingAttachmentDraft[] = [];
    for (const file of Array.from(fileList)) {
      try {
        const b64 = await readFileAsBase64(file);
        const check = checkRelayAttachmentSize(b64);
        if (!check.ok) {
          setError(`${file.name}: ${check.message}`);
          continue;
        }
        const mimeType = file.type || "application/octet-stream";
        const previewUrl = mimeType.startsWith("image/") ? URL.createObjectURL(file) : undefined;
        added.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          mimeType,
          sizeBytes: file.size,
          dataBase64: b64,
          previewUrl,
        });
      } catch (e) {
        setError(formatErr(e));
      }
    }
    if (added.length > 0) {
      setPendingAttachments((prev) => [...prev, ...added]);
    }
  };

  const handleRemoveAttachment = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((a) => a.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.localId !== localId);
    });
  };

  const send = async () => {
    const text = draft.trim() || (pendingAttachments.length > 0 ? "Please inspect the attached file(s)." : "");
    if (!text || sending) return;
    const toUpload = pendingAttachments;
    setSending(true);
    setNotice(null);
    setError(null);
    try {
      if (threadId === null) {
        if (!activeProfileId) throw new Error("No profile available — connect one on the host first.");
        setOptimisticUser(text);
        setDraft("");
        const body: Record<string, unknown> = {
          profileId: activeProfileId,
          permissionMode: draftPermissionMode,
        };
        if (selectedProjectId) body.projectId = selectedProjectId;
        const chosenModel = draftModel ?? activeProfile?.defaultModel ?? null;
        if (chosenModel) body.model = chosenModel;
        if (draftEffort) body.effort = draftEffort;
        const created = await rpc<ThreadRecord>(client, "POST", "/api/threads", body);
        let attachmentIds: string[] = [];
        try {
          if (toUpload.length > 0) {
            attachmentIds = await uploadPendingAttachments(created.id, toUpload);
            clearPendingAttachments(toUpload);
          }
          await rpc(client, "POST", `/api/threads/${encodeURIComponent(created.id)}/messages`, {
            text,
            ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          });
        } catch (msgErr) {
          setError(`Thread created, but failed to send message: ${formatErr(msgErr)}`);
          setDraft(text);
          setOptimisticUser(null);
          setThread(created);
          createdThreadIdRef.current = created.id;
          onThreadCreated?.(created.id);
          return;
        }
        const seededEvent: ThreadEventRecord = {
          id: `optimistic-${created.id}-1`,
          threadId: created.id,
          seq: 1,
          type: "user_message",
          payloadJson: JSON.stringify({ type: "user_message", text }),
          createdAt: Date.now(),
        } as ThreadEventRecord;
        createdThreadIdRef.current = created.id;
        setThread({ ...created, status: "running" });
        prevStatusRef.current = "running";
        setEvents([seededEvent]);
        setOptimisticUser(null);
        client.noteSeq(created.id, 1);
        onThreadCreated?.(created.id);
      } else {
        setDraft("");
        let attachmentIds: string[] = [];
        if (toUpload.length > 0) {
          attachmentIds = await uploadPendingAttachments(threadId, toUpload);
          clearPendingAttachments(toUpload);
        }
        await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, {
          text,
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        });
      }
    } catch (e) {
      setError(formatErr(e));
      setDraft(text);
      setOptimisticUser(null);
    } finally {
      setSending(false);
    }
  };

  const queueMessage = async () => {
    const text = draft.trim();
    if (!text || sending || threadId === null) return;
    setSending(true);
    setNotice(null);
    setError(null);
    try {
      const created = await rpc<{ id: string; text: string }>(
        client,
        "POST",
        `/api/threads/${encodeURIComponent(threadId)}/queue`,
        { text },
      );
      setDraft("");
      setQueueItems((prev) => [...prev, { id: created.id, text: created.text }]);
      setNotice("Message queued for next turn.");
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setSending(false);
    }
  };

  const removeQueueItem = async (itemId: string) => {
    if (threadId === null) return;
    try {
      await rpc(client, "DELETE", `/api/threads/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(itemId)}`);
      setQueueItems((prev) => prev.filter((q) => q.id !== itemId));
    } catch (e) {
      setError(formatErr(e));
    }
  };

  const handleSelectModel = async (selection: ModelSelection) => {
    onPrefs({ ...prefs, lastProfileId: selection.profileId });
    if (threadId === null) {
      setDraftModel(selection.model);
      setDraftEffort(selection.effort);
      return;
    }
    const switchingProvider = thread?.profileId !== undefined && selection.profileId !== thread.profileId;
    setNotice(null);
    setError(null);
    try {
      const patchBody: Record<string, unknown> = {
        profileId: selection.profileId,
        model: selection.model,
        effort: selection.effort,
      };
      const updated = await rpc<ThreadRecord>(
        client,
        "PATCH",
        `/api/threads/${encodeURIComponent(threadId)}`,
        patchBody,
      );
      if (updated) setThread(updated);
      if (switchingProvider) {
        const targetProfile = (profiles ?? []).find((p) => p.id === selection.profileId);
        setNotice(`Switched to ${targetProfile?.name ?? selection.profileId} — next message will include a handoff summary.`);
      } else {
        setNotice("Model updated.");
      }
      void refreshContext(threadId);
    } catch (e) {
      setError(formatErr(e));
    }
  };

  const handleSelectPermissionMode = async (mode: PermissionMode) => {
    if (threadId === null) {
      setDraftPermissionMode(mode);
      return;
    }
    setError(null);
    try {
      const updated = await rpc<ThreadRecord>(
        client,
        "PATCH",
        `/api/threads/${encodeURIComponent(threadId)}`,
        { permissionMode: mode },
      );
      if (updated) setThread(updated);
      setNotice(`Permission mode set to ${mode}.`);
    } catch (e) {
      setError(formatErr(e));
    }
  };

  const handleCompact = async () => {
    if (threadId === null || contextBusy) return;
    setContextBusy(true);
    setError(null);
    setNotice(null);
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/compact`, {});
      setNotice("Context compacted.");
      void refreshContext(threadId);
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setContextBusy(false);
    }
  };

  const handleResetContext = async (withHandoff: boolean) => {
    if (threadId === null || contextBusy) return;
    setContextBusy(true);
    setError(null);
    setNotice(null);
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/reset-context`, { withHandoff });
      setNotice(withHandoff ? "Context reset with handoff summary." : "Context reset (clean).");
      void refreshContext(threadId);
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setContextBusy(false);
    }
  };

  const handleRegenerateTitle = async () => {
    if (threadId === null || contextBusy) return;
    setContextBusy(true);
    setError(null);
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/regenerate-title`, {});
      setNotice("Title updated.");
      scheduleThreadRefresh(threadId);
    } catch (e) {
      setError(formatErr(e));
    } finally {
      setContextBusy(false);
    }
  };

  const handleForkLatest = () => {
    if (threadId === null || !lastAssistant) return;
    const upToSeq = lastAssistant.upToSeq ?? lastAssistant.seq;
    if (upToSeq === undefined) return;
    void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq })
      .then(() => setNotice("Fork created."))
      .catch((err) => setNotice(formatErr(err)));
  };

  const decide = async (reqId: string, decision: "allow" | "deny") => {
    if (threadId === null) return;
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/permissions/${encodeURIComponent(reqId)}`, { decision });
      setNotice(`Permission ${decision === "allow" ? "approved" : "denied"}.`);
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setNotice(`No longer pending or unavailable: ${formatErr(e)}`);
    }
  };

  const decideAll = async (decision: "allow" | "deny") => {
    if (threadId === null) return;
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/permissions/all`, { decision });
      setNotice(decision === "allow" ? "Approved all pending permissions." : "Denied all pending permissions.");
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setNotice(`Could not update permissions: ${formatErr(e)}`);
    }
  };

  const speakToggle = async (key: string, text: string) => {
    if (speakingKey === key) {
      audioRef.current?.pause();
      audioRef.current = null;
      setSpeakingKey(null);
      return;
    }
    if (prefs.blockTtsOnCellular && isSlowOrMeteredConnection()) {
      setNotice("Cellular/low-bandwidth guard is on — tap again on Wi-Fi, or disable it in Settings.");
      return;
    }
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0) return;
    setTtsBusy(true);
    setNotice(null);
    try {
      const status = await rpc<{ available?: boolean; ready?: boolean }>(client, "GET", "/api/tts/status").catch(() => null);
      if (status && status.available === false) throw new Error("503 kokoro_offline");
      const res = await client.request("POST", "/api/tts/synthesize", {
        text: chunks[0]?.text,
        ...(prefs.ttsVoice ? { voice: prefs.ttsVoice } : {}),
        speed: prefs.ttsSpeed,
      });
      if (res.status === 503) { setNotice("Kokoro is offline on the host."); return; }
      const b64 = (res.body as { audioBase64?: unknown; data?: unknown } | null)?.audioBase64
        ?? (res.body as { data?: unknown } | null)?.data;
      if (typeof b64 !== "string") { setNotice("Audio format not supported over the relay yet."); return; }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" }));
      audioRef.current?.pause();
      const audio = new Audio(url);
      audio.onended = () => {
        setSpeakingKey((prev) => (prev === key ? null : prev));
        URL.revokeObjectURL(url);
      };
      audioRef.current = audio;
      setSpeakingKey(key);
      await audio.play();
    } catch (e) {
      setSpeakingKey(null);
      setNotice(/kokoro_offline|503/.test(errorText(e)) ? "Kokoro is offline on the host." : `TTS unavailable: ${errorText(e)}`);
    } finally {
      setTtsBusy(false);
    }
  };

  if (!connected) {
    return (
      <EmptyState
        title="Host offline"
        body="Reconnect to view this thread."
        action={<Button onClick={onBack}><ArrowLeft size={16} aria-hidden /> Back</Button>}
      />
    );
  }
  if (loading && events.length === 0 && (threadId !== null || profiles === null)) {
    return <EmptyState title={threadId === null ? "Preparing chat…" : "Loading thread…"} />;
  }
  if (error && threadId !== null && !thread && events.length === 0) {
    return <EmptyState title="Thread unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;
  }

  const sendDisabled = draftMode && !activeProfileId;
  const activeModel = draftMode ? (draftModel ?? activeProfile?.defaultModel ?? null) : (thread?.model ?? null);
  const activeEffort = draftMode ? draftEffort : (thread?.effort ?? null);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "hidden" }}>
      {/* Compact thread header with hairline separator matching desktop */}
      <div style={{ display: "flex", alignItems: "center", gap: 4, paddingBottom: 8, marginBottom: 6, borderBottom: "1px solid var(--border-hairline)" }}>
        <IconButton label="Back" size={40} onClick={onBack}><ArrowLeft size={19} aria-hidden /></IconButton>
        {draftMode ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 16.5, letterSpacing: "-0.01em" }}>New thread</div>
          </div>
        ) : (
          <>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 16, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", letterSpacing: "-0.01em" }}>
                {thread?.title ?? "Thread"}
              </div>
              <div className="tnum" style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--muted-foreground)", minWidth: 0 }}>
                {running ? (
                  <span aria-hidden style={{ width: 6, height: 6, borderRadius: 999, background: "var(--success)", display: "inline-block", flexShrink: 0 }} className="nc-pulse-dot" />
                ) : null}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {[thread?.status ?? "—", thread?.model ?? activeProfile?.defaultModel].filter(Boolean).join(" · ")}
                </span>
                {pendingIds.length > 0 ? (
                  <span style={{ flexShrink: 0, color: "var(--warning-text)" }}>
                    · {pendingIds.length} approval{pendingIds.length > 1 ? "s" : ""}
                  </span>
                ) : null}
              </div>
            </div>
            <IconButton
              label="Search timeline"
              size={38}
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) { setSearchQuery(""); setSearchMatchIdx(0); }
                  return !v;
                });
              }}
            >
              <Search size={17} aria-hidden />
            </IconButton>
            <IconButton label="Open thread panel" size={38} onClick={() => setPanelOpen(true)}>
              <PanelRight size={17} aria-hidden />
            </IconButton>
            {running ? (
              <IconButton label="Stop turn" variant="destructive" size={36} onClick={() => setCancelOpen(true)}>
                <Square size={12} aria-hidden />
              </IconButton>
            ) : null}
          </>
        )}
      </div>

      {/* Inline TimelineSearchBar matching desktop TimelineSearchBar.tsx */}
      {!draftMode && searchOpen ? (
        <div
          className="nc-search-in"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            paddingBottom: 8,
            marginBottom: 4,
            borderBottom: "1px solid var(--border-hairline)",
          }}
        >
          <Input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setSearchMatchIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearchOpen(false);
                setSearchQuery("");
                setSearchMatchIdx(0);
              } else if (e.key === "Enter" && searchMatchKeys.length > 0) {
                e.preventDefault();
                setSearchMatchIdx((i) =>
                  e.shiftKey
                    ? (i - 1 + searchMatchKeys.length) % searchMatchKeys.length
                    : (i + 1) % searchMatchKeys.length,
                );
              }
            }}
            placeholder="Search messages…"
            aria-label="Search messages"
            style={{ flex: 1, minWidth: 0, minHeight: 36, fontSize: 13.5, borderRadius: 10 }}
          />
          <span className="tnum" style={{ fontSize: 11.5, color: "var(--muted-foreground)", flexShrink: 0, minWidth: 36, textAlign: "center" }}>
            {searchQuery.trim()
              ? searchMatchKeys.length > 0
                ? `${safeMatchIdx + 1}/${searchMatchKeys.length}`
                : "0/0"
              : ""}
          </span>
          <IconButton
            label="Previous match"
            size={32}
            disabled={searchMatchKeys.length === 0}
            onClick={() => setSearchMatchIdx((i) => (i - 1 + searchMatchKeys.length) % searchMatchKeys.length)}
          >
            <ChevronUp size={15} aria-hidden />
          </IconButton>
          <IconButton
            label="Next match"
            size={32}
            disabled={searchMatchKeys.length === 0}
            onClick={() => setSearchMatchIdx((i) => (i + 1) % searchMatchKeys.length)}
          >
            <ChevronDown size={15} aria-hidden />
          </IconButton>
          <IconButton
            label={searchQuery ? "Clear search" : "Close search"}
            size={32}
            onClick={() => {
              if (searchQuery) { setSearchQuery(""); setSearchMatchIdx(0); searchInputRef.current?.focus(); }
              else { setSearchOpen(false); }
            }}
          >
            <X size={15} aria-hidden />
          </IconButton>
        </div>
      ) : null}

      {notice ? <div style={{ marginBottom: 8 }}><Banner tone="muted" role="status">{notice}</Banner></div> : null}
      {error ? <div style={{ marginBottom: 8 }}><Banner tone="destructive" role="alert">{error}</Banner></div> : null}

      {draftMode ? (
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", justifyContent: optimisticUser ? "flex-start" : "center", padding: optimisticUser ? "8px 0" : 24 }}>
          {optimisticUser ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <div
                  style={{
                    maxWidth: "85%",
                    background: "var(--surface-selected)",
                    border: "1px solid var(--surface-selected-border)",
                    borderRadius: "16px 16px 4px 16px",
                    padding: "9px 13px",
                    fontSize: 14,
                    lineHeight: 1.5,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {optimisticUser}
                </div>
              </div>
              <div className="nc-shimmer-text" style={{ fontSize: 13, paddingLeft: 4 }}>
                Starting thread…
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
              <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.01em" }}>What can I help with?</div>
              <div style={{ fontSize: 13.5, color: "var(--muted-foreground)", maxWidth: 300, lineHeight: 1.5 }}>
                Pick a provider, model, or optional project and send your first message through the E2EE relay.
              </div>
              <button
                type="button"
                className="nc-press"
                onClick={() => setDraftProjectSheetOpen(true)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  minHeight: 34,
                  padding: "4px 12px",
                  borderRadius: 999,
                  border: "1px solid var(--border)",
                  background: "var(--surface-recessed)",
                  color: activeProject ? "var(--foreground)" : "var(--muted-foreground)",
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                <Folder size={13} aria-hidden style={{ opacity: 0.7 }} />
                <span>{activeProject ? activeProject.name : "No project"}</span>
              </button>
              {profiles !== null && profiles.length === 0 ? (
                <div style={{ marginTop: 6, maxWidth: 300 }}>
                  <Banner tone="warning">No profiles are connected yet — connect one on the host to start chatting.</Banner>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div
            ref={scrollRef}
            onScroll={onScroll}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              overflowX: "hidden",
              overscrollBehavior: "contain",
              WebkitOverflowScrolling: "touch",
              paddingTop: 2,
            }}
          >
            <div style={{ width: "100%", maxWidth: 768, margin: "0 auto" }}>
              {hasMore && oldestSeq !== null ? (
                <div style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}>
                  <Button
                    variant="secondary"
                    disabled={loadingEarlier}
                    style={{ minHeight: 32, padding: "4px 12px", fontSize: 12, borderRadius: 999 }}
                    onClick={() => void loadEarlier()}
                  >
                    {loadingEarlier ? "Loading earlier…" : "Load earlier messages"}
                  </Button>
                </div>
              ) : null}
              {timelineItems.length === 0 ? (
                <EmptyState title="No messages yet" body="Send the first message below." />
              ) : (
                <ThreadTimeline
                  items={timelineItems}
                  pendingCount={pendingIds.length}
                  speakingKey={speakingKey}
                  ttsBusy={ttsBusy}
                  searchQuery={searchOpen ? searchQuery : ""}
                  activeMatchKey={searchOpen ? activeMatchKey : null}
                  onCopy={(text) => void copyText(text)}
                  onRate={(rating) =>
                    void rpc(client, "PUT", `/api/threads/${encodeURIComponent(threadId)}/ratings`, { rating })
                      .then(() => setNotice(`Rated ${rating}/5.`))
                      .catch((err) => setNotice(formatErr(err)))
                  }
                  onSpeakToggle={(key, text) => void speakToggle(key, text)}
                  onFork={(upToSeq) =>
                    void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq })
                      .then(() => setNotice("Fork created."))
                      .catch((err) => setNotice(formatErr(err)))
                  }
                  onPermission={(reqId, decision) => void decide(reqId, decision)}
                  onPermissionAll={(decision) => void decideAll(decision)}
                />
              )}
              {fallbackThreadError ? (
                <div style={{ margin: "6px 0 12px" }}>
                  <Banner tone="destructive" role="alert">
                    <AlertTriangle size={15} aria-hidden style={{ flexShrink: 0, marginTop: 2 }} />
                    <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{fallbackThreadError}</span>
                  </Banner>
                </div>
              ) : null}
              <div ref={bottomRef} />
            </div>
          </div>
          {showJump ? (
            <button
              type="button"
              className="nc-press nc-blur"
              onClick={() => {
                atBottomRef.current = true;
                setShowJump(false);
                bottomRef.current?.scrollIntoView({ behavior: "smooth" });
              }}
              style={{
                position: "absolute",
                bottom: 10,
                right: 10,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                borderRadius: 999,
                border: "1px solid var(--border-strong)",
                padding: "8px 13px",
                color: "var(--foreground)",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <ArrowDown size={14} aria-hidden /> Jump to latest
            </button>
          ) : null}
        </div>
      )}

      <MobileComposer
        client={client}
        value={draft}
        onChange={setDraft}
        onSend={() => void send()}
        onQueue={() => void queueMessage()}
        onStop={() => setCancelOpen(true)}
        sending={sending}
        running={running}
        draftMode={draftMode}
        connected={connected}
        profiles={profiles ?? []}
        activeProfileId={activeProfileId}
        activeModel={activeModel}
        activeEffort={activeEffort}
        onSelectModel={(sel) => void handleSelectModel(sel)}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={draftMode ? setSelectedProjectId : undefined}
        permissionMode={(draftMode ? draftPermissionMode : (thread?.permissionMode ?? "prompt")) as PermissionMode}
        onSelectPermissionMode={(mode) => void handleSelectPermissionMode(mode)}
        contextInfo={contextInfo}
        contextBusy={contextBusy}
        onCompact={!draftMode ? () => void handleCompact() : undefined}
        onResetWithHandoff={!draftMode ? () => void handleResetContext(true) : undefined}
        onResetClean={!draftMode ? () => void handleResetContext(false) : undefined}
        queueItems={queueItems}
        onRemoveQueueItem={!draftMode ? (itemId) => void removeQueueItem(itemId) : undefined}
        attachments={pendingAttachments}
        onAddFiles={(files) => void handleAddFiles(files)}
        onRemoveAttachment={handleRemoveAttachment}
        sendDisabled={sendDisabled}
      />

      {/* Draft empty-state project picker sheet */}
      {draftMode && draftProjectSheetOpen ? (
        <BottomSheet title="Choose project" onClose={() => setDraftProjectSheetOpen(false)}>
          <div>
            <ListRow
              borderTop={false}
              title={<span style={selectedProjectId === null ? { color: "var(--primary)" } : undefined}>No project</span>}
              subtitle="Start the thread without binding a workspace directory."
              onClick={() => { setSelectedProjectId(null); setDraftProjectSheetOpen(false); }}
            />
            {projects.map((proj) => (
              <ListRow
                key={proj.id}
                title={<span style={proj.id === selectedProjectId ? { color: "var(--primary)" } : undefined}>{proj.name}</span>}
                subtitle={proj.rootPath}
                onClick={() => { setSelectedProjectId(proj.id); setDraftProjectSheetOpen(false); }}
              />
            ))}
          </div>
        </BottomSheet>
      ) : null}

      {/* Full-height 5-tab right panel drawer */}
      {!draftMode && panelOpen && thread ? (
        <ThreadRightPanel
          client={client}
          connected={connected}
          thread={thread}
          contextInfo={contextInfo}
          busy={contextBusy}
          hasForkTarget={Boolean(lastAssistant)}
          onRegenerateTitle={() => void handleRegenerateTitle()}
          onCompact={() => void handleCompact()}
          onResetWithHandoff={() => void handleResetContext(true)}
          onResetClean={() => void handleResetContext(false)}
          onForkLatest={handleForkLatest}
          onOpenThread={(id) => {
            setPanelOpen(false);
            onOpenThread?.(id);
          }}
          onClose={() => setPanelOpen(false)}
        />
      ) : null}

      {!draftMode ? (
        <ConfirmDialog
          open={cancelOpen}
          title="Stop this turn?"
          body="Cancels the running turn. Never queued offline."
          confirmLabel="Stop turn"
          destructive
          onConfirm={() => {
            setCancelOpen(false);
            void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/cancel`)
              .then(() => scheduleIncrementalResync(threadId))
              .catch((e) => setError(formatErr(e)));
          }}
          onCancel={() => setCancelOpen(false)}
        />
      ) : null}
    </div>
  );
}
