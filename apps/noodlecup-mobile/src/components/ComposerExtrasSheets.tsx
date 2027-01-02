import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, Check, Minimize2, Plus, RotateCcw, Sparkles, Terminal } from "lucide-react";
import type { PermissionMode, SavedPromptRecord, SkillRecord } from "@noodlecup/domain";
import {
  PERMISSION_MODE_OPTIONS,
  contextToneVar,
  formatTokenCount,
  type ThreadContextInfo,
} from "../lib/threadHelpers.js";
import { errorText, rpc } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import { Banner, BottomSheet, Button, EmptyState, Input, ListRow, ProgressBar, Textarea } from "./ui/primitives.js";

/* --- Context actions sheet (compact / handoff / clean reset / switch) --- */

export function ContextActionsSheet({
  contextInfo,
  busy,
  onCompact,
  onResetWithHandoff,
  onResetClean,
  onSwitchModel,
  onClose,
}: {
  contextInfo: ThreadContextInfo | null;
  busy: boolean;
  onCompact: () => void;
  onResetWithHandoff: () => void;
  onResetClean: () => void;
  onSwitchModel: () => void;
  onClose: () => void;
}) {
  const usedPct = contextInfo?.usedPct ?? null;
  const usedText = formatTokenCount(contextInfo?.usedTokens, contextInfo?.estimated);
  const limitText = formatTokenCount(contextInfo?.limitTokens, false);
  const pctLabel = usedPct !== null && Number.isFinite(usedPct)
    ? `${contextInfo?.estimated ? "~" : ""}${Math.round(usedPct)}%`
    : "—";

  return (
    <BottomSheet title="Context & handoff" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-hairline)",
            background: "var(--surface-recessed)",
            padding: 12,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 13 }}>
            <span style={{ color: "var(--muted-foreground)", fontWeight: 500 }}>Context window</span>
            <span className="tnum" style={{ fontWeight: 700, color: "var(--foreground)" }}>
              {usedText} / {limitText} ({pctLabel})
            </span>
          </div>
          <ProgressBar
            valuePct={usedPct !== null && Number.isFinite(usedPct) ? Math.min(100, Math.max(0, usedPct)) : null}
            toneVar={contextToneVar(usedPct)}
            label="Context window usage"
          />
          {contextInfo?.estimated ? (
            <div style={{ fontSize: 11.5, color: "var(--subtle-foreground)" }}>
              ~ Estimated from thread events (harness did not report exact token counts).
            </div>
          ) : null}
        </div>

        <div>
          <ListRow
            borderTop={false}
            title="Compact context"
            subtitle="Ask the harness to summarize history in place."
            leading={<Minimize2 size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
            onClick={busy ? undefined : () => { onClose(); onCompact(); }}
          />
          <ListRow
            title="Reset context with handoff"
            subtitle="Start a fresh session carrying a concise summary forward."
            leading={<ArrowLeftRight size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
            onClick={busy ? undefined : () => { onClose(); onResetWithHandoff(); }}
          />
          <ListRow
            title="Reset context (clean)"
            subtitle="Start a fresh session without injecting prior summary."
            leading={<RotateCcw size={17} aria-hidden style={{ color: "var(--warning-text)" }} />}
            onClick={busy ? undefined : () => { onClose(); onResetClean(); }}
          />
          <ListRow
            title="Switch provider / model (with handoff)"
            subtitle="Change harness or model; next message includes a handoff summary."
            leading={<Sparkles size={17} aria-hidden style={{ color: "var(--primary)" }} />}
            onClick={() => { onClose(); onSwitchModel(); }}
          />
        </div>
      </div>
    </BottomSheet>
  );
}

/* --- Saved prompts sheet (GET/POST /api/prompts) --- */

export function SavedPromptsSheet({
  client,
  connected,
  onInsert,
  onClose,
}: {
  client: RelayClient;
  connected: boolean;
  onInsert: (content: string) => void;
  onClose: () => void;
}) {
  const [prompts, setPrompts] = useState<SavedPromptRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!connected) return;
    setError(null);
    try {
      const list = await rpc<SavedPromptRecord[]>(client, "GET", "/api/prompts");
      setPrompts(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(errorText(e));
    }
  }, [client, connected]);

  useEffect(() => { void load(); }, [load]);

  const handleCreate = async () => {
    const t = title.trim();
    const c = content.trim();
    if (!t || !c || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await rpc<SavedPromptRecord>(client, "POST", "/api/prompts", { title: t, content: c });
      setPrompts((prev) => [created, ...(prev ?? [])]);
      setTitle("");
      setContent("");
      setCreating(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet title="Saved prompts" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}

        {creating ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Prompt title"
              aria-label="Prompt title"
            />
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Prompt content…"
              aria-label="Prompt content"
              rows={4}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="secondary" style={{ flex: 1 }} onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                style={{ flex: 1 }}
                disabled={!title.trim() || !content.trim() || saving}
                onClick={() => void handleCreate()}
              >
                {saving ? "Saving…" : "Save prompt"}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setCreating(true)} style={{ minHeight: 40, fontSize: 13.5 }}>
            <Plus size={15} aria-hidden /> New saved prompt
          </Button>
        )}

        {prompts === null ? (
          <EmptyState title="Loading prompts…" />
        ) : prompts.length === 0 ? (
          <EmptyState title="No saved prompts" body="Create a reusable prompt above to insert it anytime." />
        ) : (
          <div>
            {prompts.map((p, i) => (
              <ListRow
                key={p.id}
                borderTop={i > 0}
                title={p.title}
                subtitle={
                  <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                    {p.content}
                  </span>
                }
                onClick={() => { onInsert(p.content); onClose(); }}
              />
            ))}
          </div>
        )}
      </div>
    </BottomSheet>
  );
}

/* --- Skills sheet (GET /api/skills) --- */

export function SkillsSheet({
  client,
  connected,
  projectId,
  onInsert,
  onClose,
}: {
  client: RelayClient;
  connected: boolean;
  projectId: string | null;
  onInsert: (snippet: string) => void;
  onClose: () => void;
}) {
  const [skills, setSkills] = useState<SkillRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) return;
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    void rpc<SkillRecord[]>(client, "GET", `/api/skills${qs}`)
      .then((list) => setSkills(Array.isArray(list) ? list : []))
      .catch((e) => setError(errorText(e)));
  }, [client, connected, projectId]);

  return (
    <BottomSheet title="Skills & workflows" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}
        {skills === null ? (
          <EmptyState title="Loading skills…" />
        ) : skills.length === 0 ? (
          <EmptyState title="No skills found" body="No builtin, user, or project skills were reported by the host." />
        ) : (
          <div>
            {skills.map((s, i) => (
              <ListRow
                key={`${s.source}:${s.name}:${s.path}`}
                borderTop={i > 0}
                leading={<Terminal size={16} aria-hidden style={{ color: "var(--muted-foreground)" }} />}
                title={s.name}
                subtitle={s.description || s.source}
                onClick={() => { onInsert(`Use skill "${s.name}": `); onClose(); }}
              />
            ))}
          </div>
        )}
      </div>
    </BottomSheet>
  );
}

/* --- Permission mode sheet (exact domain enum: prompt | auto) --- */

export function PermissionModeSheet({
  value,
  onSelect,
  onClose,
}: {
  value: PermissionMode;
  onSelect: (mode: PermissionMode) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title="Permission mode" onClose={onClose}>
      <div>
        {PERMISSION_MODE_OPTIONS.map((opt, i) => {
          const selected = opt.value === value;
          return (
            <ListRow
              key={opt.value}
              borderTop={i > 0}
              title={<span style={selected ? { color: "var(--primary)" } : undefined}>{opt.label}</span>}
              subtitle={opt.hint}
              onClick={() => { onSelect(opt.value); onClose(); }}
              trailing={selected ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
            />
          );
        })}
      </div>
    </BottomSheet>
  );
}
