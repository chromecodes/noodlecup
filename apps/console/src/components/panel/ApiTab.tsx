import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Send, Trash2, X } from "lucide-react";
import { api } from "../../api.js";
import type {
  ApiCollectionRecord,
  ApiRequestHeader,
  ApiRequestRecord,
  ApiRequestRunResult,
  ApiRequestMethod,
} from "../../lib/phaseT9Types.js";
import { formatJsonBody, formatLatencyMs } from "../../lib/perfFormat.js";
import { cn } from "../../lib/cn.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Input, Textarea } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const METHOD_OPTIONS: ApiRequestMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const METHOD_TONE: Record<ApiRequestMethod, string> = {
  GET: "text-[var(--success)]",
  POST: "text-[var(--primary)]",
  PUT: "text-[var(--warning-text)]",
  PATCH: "text-[var(--warning-text)]",
  DELETE: "text-[var(--destructive-text)]",
};

interface DraftRequest {
  id: string | null;
  name: string;
  collectionId: string | null;
  method: ApiRequestMethod;
  url: string;
  headers: ApiRequestHeader[];
  body: string;
}

const EMPTY_DRAFT: DraftRequest = {
  id: null,
  name: "",
  collectionId: null,
  method: "GET",
  url: "",
  headers: [],
  body: "",
};

/**
 * Phase T9 D2 — API Runner (Postman-lite) tab.
 *
 * Collections + saved requests, method/URL/headers/body editing, Send with
 * status badge, latency (honest `ms`), and formatted JSON body. Headers carry
 * KEY NAMES plus optional SecretStore reference names — raw secret values are
 * never stored or echoed (the server injects refs at run time).
 */
export function ApiTab({ projectId }: { projectId: string | null }) {
  const [collections, setCollections] = useState<ApiCollectionRecord[] | null>(null);
  const [requests, setRequests] = useState<ApiRequestRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [draft, setDraft] = useState<DraftRequest>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ApiRequestRunResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [collectionsRes, requestsRes] = await Promise.all([
        api.listApiCollections(projectId),
        api.listApiRequests(),
      ]);
      setCollections(collectionsRes.ok ? collectionsRes.data : null);
      setRequests(requestsRes.ok ? requestsRes.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const collectionRequests = useMemo(
    () => (requests ?? []).filter((r) => (draft.collectionId === null ? true : r.collectionId === draft.collectionId)),
    [requests, draft.collectionId],
  );

  const handleAddCollection = async () => {
    const name = newCollectionName.trim();
    if (!name) return;
    setActionError(null);
    try {
      const created = await api.createApiCollection({ name, projectId });
      setCollections((prev) => (prev ? [...prev, created] : [created]));
      setNewCollectionName("");
      setDraft((d) => ({ ...d, collectionId: created.id }));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteCollection = async (collection: ApiCollectionRecord) => {
    setActionError(null);
    try {
      await api.deleteApiCollection(collection.id);
      setCollections((prev) => (prev ? prev.filter((c) => c.id !== collection.id) : prev));
      if (draft.collectionId === collection.id) setDraft((d) => ({ ...d, collectionId: null }));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };

  const selectRequest = (request: ApiRequestRecord) => {
    setDraft({
      id: request.id,
      name: request.name,
      collectionId: request.collectionId,
      method: request.method,
      url: request.url,
      headers: request.headers.map((h) => ({ name: h.name, secretRef: h.secretRef ?? null })),
      body: request.body ?? "",
    });
    setResult(null);
    setActionError(null);
  };

  const saveDraft = async (): Promise<ApiRequestRecord | null> => {
    const name = draft.name.trim() || draft.url.trim() || "Untitled request";
    const body = {
      name,
      collectionId: draft.collectionId,
      method: draft.method,
      url: draft.url.trim(),
      headers: draft.headers.filter((h) => h.name.trim()),
      body: draft.body.trim() || null,
    };
    setSaving(true);
    setActionError(null);
    try {
      const saved = draft.id
        ? await api.patchApiRequest(draft.id, body)
        : await api.createApiRequest(body);
      if (!draft.id) setDraft((d) => ({ ...d, id: saved.id }));
      setRequests((prev) =>
        prev
          ? prev.some((r) => r.id === saved.id)
            ? prev.map((r) => (r.id === saved.id ? saved : r))
            : [...prev, saved]
          : [saved],
      );
      return saved;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSend = async () => {
    if (!draft.url.trim()) {
      setActionError("Enter a URL first.");
      return;
    }
    setRunning(true);
    setActionError(null);
    try {
      const saved = await saveDraft();
      if (!saved) return;
      const res = await api.runApiRequest(saved.id);
      setResult(res);
      setRequests((prev) =>
        prev
          ? prev.map((r) =>
              r.id === saved.id
                ? { ...r, lastStatus: res.status, lastLatencyMs: res.latencyMs }
                : r,
            )
          : prev,
      );
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const handleNewRequest = () => {
    setDraft({ ...EMPTY_DRAFT, collectionId: draft.collectionId });
    setResult(null);
    setActionError(null);
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        <span>Loading collections…</span>
      </div>
    );
  }

  if (collections === null && requests === null) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--subtle-foreground)]">
        Not available on this server yet — the API runner ships with a newer Noodlecup server.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Collections rail */}
      <div className="shrink-0 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setDraft((d) => ({ ...d, collectionId: null }))}
            className={cn(
              "cursor-pointer rounded-md px-2 py-1 text-[11px] transition",
              draft.collectionId === null
                ? "bg-[var(--state-active)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
            )}
          >
            All requests
          </button>
          {(collections ?? []).map((collection) => (
            <span key={collection.id} className="inline-flex items-center">
              <button
                type="button"
                onClick={() => setDraft((d) => ({ ...d, collectionId: collection.id }))}
                className={cn(
                  "cursor-pointer rounded-md px-2 py-1 text-[11px] transition",
                  draft.collectionId === collection.id
                    ? "bg-[var(--state-active)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                )}
                title={collection.name}
              >
                {collection.name}
              </button>
              <button
                type="button"
                aria-label={`Delete collection ${collection.name}`}
                onClick={() => void handleDeleteCollection(collection)}
                className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          ))}
          <span className="ml-auto flex items-center gap-1">
            <Input
              value={newCollectionName}
              onChange={(e) => setNewCollectionName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void handleAddCollection(); }}
              placeholder="new collection…"
              aria-label="New collection name"
              className="h-6 w-32 px-2 text-[11px]"
            />
            <Button variant="ghost" size="icon-sm" aria-label="Add collection" disabled={!newCollectionName.trim()} onClick={() => void handleAddCollection()}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Request list */}
        <div className="w-44 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] py-1">
          {collectionRequests.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">No saved requests.</div>
          ) : (
            collectionRequests.map((request) => (
              <button
                key={request.id}
                type="button"
                onClick={() => selectRequest(request)}
                className={cn(
                  "block w-full cursor-pointer px-2 py-1 text-left transition",
                  draft.id === request.id ? "bg-[var(--state-active)]" : "hover:bg-[var(--state-hover)]",
                )}
                title={`${request.method} ${request.url}`}
              >
                <span className={cn("block font-mono text-[10px] font-semibold", METHOD_TONE[request.method])}>
                  {request.method}
                </span>
                <span className="block truncate text-[11px] text-[var(--foreground)]">{request.name}</span>
                {request.lastStatus !== null ? (
                  <span className="text-[10px] text-[var(--subtle-foreground)]">last: {request.lastStatus}</span>
                ) : null}
              </button>
            ))
          )}
          <button
            type="button"
            onClick={handleNewRequest}
            className="mt-1 block w-full cursor-pointer px-2 py-1 text-left text-[11px] text-[var(--primary)] hover:bg-[var(--state-hover)]"
          >
            + New request
          </button>
        </div>

        {/* Editor + response */}
        <div className="min-w-0 flex-1 overflow-y-auto p-2.5">
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Select
                value={draft.method}
                onValueChange={(v) =>
                  setDraft((d) => ({ ...d, method: (METHOD_OPTIONS as string[]).includes(v ?? "") ? (v as ApiRequestMethod) : d.method }))
                }
                items={toSelectItems(METHOD_OPTIONS.map((m) => ({ value: m, label: m })))}
              >
                <SelectTrigger aria-label="HTTP method" className="h-7 w-24 px-2 font-mono text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {METHOD_OPTIONS.map((m) => (
                    <SelectItem key={m} value={m}>{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={draft.url}
                onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
                placeholder="https://api.example.com/v1/items"
                aria-label="Request URL"
                className="h-7 min-w-0 flex-1 px-2 font-mono text-[11px]"
              />
              <Button variant="default" size="sm" className="h-7 px-2 text-[11px]" disabled={running || saving} onClick={() => void handleSend()}>
                {running || saving ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Send className="h-3 w-3" aria-hidden="true" />}
                <span>Send</span>
              </Button>
            </div>

            <Input
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder="Request name (optional)"
              aria-label="Request name"
              className="h-7 px-2 text-[11px]"
            />

            {/* Headers: key names + SecretStore refs only — never raw values */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                  Headers (SecretStore refs only)
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setDraft((d) => ({ ...d, headers: [...d.headers, { name: "", secretRef: null }] }))}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>Add header</span>
                </Button>
              </div>
              {draft.headers.map((header, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    value={header.name}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        headers: d.headers.map((h, j) => (j === i ? { ...h, name: e.target.value } : h)),
                      }))
                    }
                    placeholder="Header-Name"
                    aria-label={`Header ${i + 1} name`}
                    className="h-6 min-w-0 flex-1 px-2 font-mono text-[10.5px]"
                  />
                  <Input
                    value={header.secretRef ?? ""}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        headers: d.headers.map((h, j) =>
                          j === i ? { ...h, secretRef: e.target.value.trim() || null } : h,
                        ),
                      }))
                    }
                    placeholder="secretRef (SecretStore key name)"
                    aria-label={`Header ${i + 1} secret reference`}
                    className="h-6 min-w-0 flex-1 px-2 font-mono text-[10.5px]"
                    title="SecretStore key name injected at run time — the raw value never touches this form"
                  />
                  <button
                    type="button"
                    aria-label={`Remove header ${i + 1}`}
                    onClick={() => setDraft((d) => ({ ...d, headers: d.headers.filter((_, j) => j !== i) }))}
                    className="shrink-0 cursor-pointer rounded p-1 text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
              <p className="text-[10px] text-[var(--subtle-foreground)]">
                Values live in SecretStore — reference them by key name; raw secrets are never stored or echoed.
              </p>
            </div>

            <div className="space-y-1">
              <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                JSON body
              </span>
              <Textarea
                value={draft.body}
                onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                placeholder='{"key": "value"}'
                aria-label="Request body"
                rows={4}
                className="w-full font-mono text-[11px]"
              />
            </div>

            {actionError ? (
              <div className="rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2 py-1.5 text-[11px] text-[var(--destructive-text)]">
                {actionError}
              </div>
            ) : null}

            {/* Response */}
            {result ? (
              <div className="space-y-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      result.status !== null && result.status >= 200 && result.status < 300
                        ? "success"
                        : result.status !== null
                          ? "destructive"
                          : "muted"
                    }
                  >
                    {result.status !== null ? String(result.status) : "no response"}
                    {result.statusText ? ` ${result.statusText}` : ""}
                  </Badge>
                  <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                    {formatLatencyMs(result.latencyMs)}
                  </span>
                  {result.truncated ? (
                    <Badge variant="warning">truncated</Badge>
                  ) : null}
                  {result.error ? (
                    <span className="text-[11px] text-[var(--destructive-text)]">{result.error}</span>
                  ) : null}
                </div>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--readback-foreground)]">
                  {formatJsonBody(result.bodyText)}
                </pre>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}