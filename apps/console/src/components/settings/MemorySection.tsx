import { useCallback, useEffect, useState } from "react";
import type { MemoryScope, ProjectMemoryRecord } from "@noodlecup/domain";
import { BookOpen, Loader2, Plus, Search, Trash2 } from "lucide-react";
import { api } from "../../api.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input, Textarea } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { SettingsEmptyState, SettingsToolbar } from "./SettingsPrimitives.js";

const SCOPE_OPTIONS = [
  { value: "global", label: "Global" },
  { value: "project", label: "Project" },
] as const;

/**
 * Settings → Memory: inspect, search, add, and delete persistent project
 * learnings (secret-guarded server-side, zero hex, zero native <select>).
 */
export function MemorySection() {
  const [memories, setMemories] = useState<ProjectMemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [scope, setScope] = useState<MemoryScope>("global");
  const [tagsText, setTagsText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async (q?: string) => {
    setLoading(true);
    setError(null);
    try {
      setMemories(await api.listMemories({ q }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void load(query); }, 150);
    return () => clearTimeout(timer);
  }, [load, query]);

  const resetForm = () => {
    setTitle("");
    setSummary("");
    setBody("");
    setScope("global");
    setTagsText("");
    setFormError(null);
  };

  const handleSave = async () => {
    if (!title.trim() || !summary.trim() || !body.trim()) {
      setFormError("Title, summary, and body are required.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const created = await api.createMemory({
        scope,
        title: title.trim(),
        summary: summary.trim(),
        body: body.trim(),
        tags,
      });
      setMemories((prev) => [created, ...prev]);
      resetForm();
      setAdding(false);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteMemory(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-4">
      <SettingsToolbar className="justify-between">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--subtle-foreground)]" />
          <Input
            className="w-full pl-8 text-xs"
            placeholder="Search saved memories…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button
          variant={adding ? "ghost" : "secondary"}
          size="sm"
          onClick={() => {
            if (adding) resetForm();
            setAdding((v) => !v);
          }}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{adding ? "Cancel" : "Add memory"}</span>
        </Button>
      </SettingsToolbar>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {adding ? (
        <Card className="space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Title</span>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short title" />
            </label>
            <div className="space-y-1 text-xs">
              <span className="block text-[var(--muted-foreground)]">Scope</span>
              <Select
                value={scope}
                onValueChange={(v) => setScope(v === "project" ? "project" : "global")}
                items={toSelectItems(SCOPE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Memory scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCOPE_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Summary (shown in search)</span>
            <Input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="One-line takeaway" />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Body</span>
            <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Durable lesson (never include secrets)…" />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Tags (comma-separated)</span>
            <Input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="build, db, gotcha" />
          </label>
          {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { resetForm(); setAdding(false); }}>Cancel</Button>
            <Button variant="default" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Save memory</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading memories…</span>
        </Card>
      ) : memories.length === 0 ? (
        <SettingsEmptyState
          icon={<BookOpen />}
          title="No saved memories yet."
          description="Add durable project or global learnings — they are secret-guarded server-side."
        />
      ) : (
        <div className="space-y-3">
          {memories.map((m) => (
            <Card key={m.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <BookOpen className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                    <span className="text-sm font-medium text-[var(--foreground)]">{m.title}</span>
                    <Badge variant={m.scope === "global" ? "accent" : "outline"}>{m.scope}</Badge>
                    {m.tags.map((t) => (
                      <Badge key={t} variant="muted">{t}</Badge>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted-foreground)]">{m.summary}</p>
                  <pre className="mt-2 whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[11px] text-[var(--readback-foreground)]">
                    {m.body}
                  </pre>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete memory ${m.title}`}
                  className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                  onClick={() => void handleDelete(m.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
