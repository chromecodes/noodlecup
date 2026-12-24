import { useEffect, useState } from "react";
import type { SkillRecord } from "@noodlecup/domain";
import { BookmarkPlus, Loader2, Search, Trash2, Wand2 } from "lucide-react";
import { api } from "../api.js";
import {
  BUILTIN_SKILLS,
  filterPrompts,
  loadSavedPrompts,
  savePromptsToStorage,
  type SavedPrompt,
} from "../lib/prompts.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Card } from "./ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "./ui/dialog.js";
import { Input, Textarea } from "./ui/input.js";

export function SavedPromptsDialog({
  open,
  draftText,
  onClose,
  onInsert,
}: {
  open: boolean;
  draftText: string;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  const [prompts, setPrompts] = useState<SavedPrompt[]>(loadSavedPrompts);
  /** True when the server `/api/prompts` endpoint answered; false → localStorage. */
  const [serverBacked, setServerBacked] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");

  // Sync with the server when the dialog opens; fall back seamlessly to the
  // localStorage prompts when the Track A endpoint is unavailable (404/501).
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCreating(false);
    setTitle("");
    setContent(draftText.trim());
    let cancelled = false;
    const useLocal = () => {
      if (cancelled) return;
      setServerBacked(false);
      setPrompts(loadSavedPrompts());
    };
    void api
      .listPrompts()
      .then((res) => {
        if (cancelled) return;
        if (!res.ok || !res.data) {
          useLocal();
          return;
        }
        setServerBacked(true);
        setPrompts(
          res.data.map((p) => ({
            id: p.id,
            title: p.title,
            content: p.content,
            createdAt: p.createdAt ?? 0,
          })),
        );
      })
      .catch(useLocal);
    return () => {
      cancelled = true;
    };
  }, [open, draftText]);

  const refreshFromServer = async (): Promise<boolean> => {
    const refreshed = await api.listPrompts();
    if (!refreshed.ok || !refreshed.data) return false;
    setPrompts(
      refreshed.data.map((p) => ({ id: p.id, title: p.title, content: p.content, createdAt: p.createdAt ?? 0 })),
    );
    return true;
  };

  const filtered = filterPrompts(prompts, query);

  const handleSave = async () => {
    if (!title.trim() || !content.trim()) return;
    if (serverBacked) {
      try {
        const created = await api.createPrompt({ title: title.trim(), content: content.trim() });
        if (created.ok && (await refreshFromServer())) {
          setCreating(false);
          setTitle("");
          setContent("");
          return;
        }
      } catch { /* fall through to the local store */ }
    }
    const next: SavedPrompt[] = [
      { id: `p-${Date.now()}`, title: title.trim(), content: content.trim(), createdAt: Date.now() },
      ...prompts,
    ];
    setPrompts(next);
    savePromptsToStorage(next);
    setCreating(false);
    setTitle("");
    setContent("");
  };

  const handleDelete = async (id: string) => {
    if (serverBacked) {
      try {
        const removed = await api.deletePrompt(id);
        if (removed.ok && (await refreshFromServer())) return;
      } catch { /* fall through to the local store */ }
    }
    const next = prompts.filter((p) => p.id !== id);
    setPrompts(next);
    savePromptsToStorage(next);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="Saved Prompts" onClose={onClose}>
        <DialogDescription className="mb-3">
          {serverBacked
            ? "Reusable prompts synced from your Noodlecup server. Click one to insert it into the composer."
            : "Reusable prompts stored locally in your browser. Click one to insert it into the composer."}
        </DialogDescription>

        {creating ? (
          <Card className="mb-3 space-y-2 p-3">
            <Input className="w-full" placeholder="Prompt title (e.g. PR summary)" value={title} onChange={(e) => setTitle(e.target.value)} />
            <Textarea className="w-full" rows={4} placeholder="Prompt template…" value={content} onChange={(e) => setContent(e.target.value)} />
            <div className="flex gap-2">
              <Button variant="default" size="sm" disabled={!title.trim() || !content.trim()} onClick={handleSave}>Save prompt</Button>
              <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>Cancel</Button>
            </div>
          </Card>
        ) : (
          <div className="mb-3 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--subtle-foreground)]" />
              <Input className="w-full pl-8 text-xs" placeholder="Search saved prompts…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <Button variant="secondary" size="sm" onClick={() => { setContent(draftText.trim()); setCreating(true); }}>
              <BookmarkPlus className="h-3.5 w-3.5" />
              <span>New</span>
            </Button>
          </div>
        )}

        <div className="max-h-72 space-y-2 overflow-y-auto">
          {filtered.map((p) => (
            <Card key={p.id} className="group flex items-start gap-2 p-3 transition hover:bg-[var(--state-hover)]">
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer text-left"
                onClick={() => {
                  onInsert(p.content);
                  onClose();
                }}
              >
                <div className="text-sm font-medium text-[var(--foreground)]">{p.title}</div>
                <div className="mt-0.5 line-clamp-2 text-xs text-[var(--muted-foreground)]">{p.content}</div>
              </button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="opacity-60 hover:text-[var(--destructive-text)] hover:opacity-100"
                title="Delete prompt"
                aria-label={`Delete prompt ${p.title}`}
                onClick={() => handleDelete(p.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </Card>
          ))}
          {filtered.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--subtle-foreground)]">No matching saved prompts.</div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SkillsDialog({
  open,
  projectId,
  onClose,
  onInsert,
}: {
  open: boolean;
  projectId?: string | null;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  const [skills, setSkills] = useState<SkillRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setError(null);
    setLoading(true);
    let cancelled = false;
    void api
      .listSkills(projectId)
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.data) {
          setSkills(res.data);
        } else {
          // Endpoint unavailable (404/501): keep local fallback honestly.
          setSkills(null);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setSkills(null);
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const q = query.trim().toLowerCase();
  const visibleServer = (skills ?? []).filter(
    (s) =>
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.source.toLowerCase().includes(q),
  );
  const visibleFallback = BUILTIN_SKILLS.filter(
    (s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="Skills & Workflows" onClose={onClose}>
        <DialogDescription className="mb-3">
          {skills !== null
            ? "Discovered built-in, project, and user SKILL.md playbooks. Click one to insert a directive."
            : "Insert a structured skill directive into your message."}
        </DialogDescription>

        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--subtle-foreground)]" />
          <Input
            className="w-full pl-8 text-xs"
            placeholder="Filter skills…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {error ? (
          <div className="mb-2 text-xs text-[var(--destructive-text)]">{error}</div>
        ) : null}

        <div className="max-h-72 space-y-2 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>Scanning skills…</span>
            </div>
          ) : skills !== null ? (
            visibleServer.length > 0 ? (
              visibleServer.map((skill) => (
                <Card key={`${skill.source}:${skill.path}`} className="transition hover:bg-[var(--state-hover)]">
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-start gap-2.5 p-3 text-left"
                    onClick={() => {
                      onInsert(`Use skill "${skill.name}" (${skill.path}).`);
                      onClose();
                    }}
                  >
                    <Wand2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-[var(--foreground)]">{skill.name}</span>
                        <Badge variant={skill.source === "builtin" ? "accent" : skill.source === "project" ? "success" : "muted"}>
                          {skill.source}
                        </Badge>
                      </div>
                      {skill.description ? (
                        <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">{skill.description}</div>
                      ) : null}
                    </div>
                  </button>
                </Card>
              ))
            ) : (
              <div className="py-6 text-center text-xs text-[var(--subtle-foreground)]">
                No matching skills found.
              </div>
            )
          ) : visibleFallback.length > 0 ? (
            visibleFallback.map((skill) => (
              <Card key={skill.id} className="transition hover:bg-[var(--state-hover)]">
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-start gap-2.5 p-3 text-left"
                  onClick={() => {
                    onInsert(skill.prompt);
                    onClose();
                  }}
                >
                  <Wand2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-[var(--foreground)]">{skill.name}</div>
                    <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">{skill.description}</div>
                  </div>
                </button>
              </Card>
            ))
          ) : (
            <div className="py-6 text-center text-xs text-[var(--subtle-foreground)]">
              No matching skills found.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
