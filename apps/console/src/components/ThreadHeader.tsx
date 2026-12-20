import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { Folder, MessageSquare, Sparkles } from "lucide-react";
import type { HarnessInfo } from "../api.js";
import { quotaBadge } from "../lib/format.js";
import { cn } from "../lib/cn.js";
import type { WsState } from "../state/useWorkspace.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Select } from "./ui/input.js";

export function ThreadHeader({
  thread,
  activeProfile,
  activeProject,
  harnesses,
  profiles,
  models,
  expandThoughts,
  onToggleExpandThoughts,
  wsState,
  onPatch,
}: {
  thread: ThreadRecord;
  activeProfile: ProfileRecord | null;
  activeProject: ProjectRecord | null;
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  models: Array<{ id: string; label: string }>;
  expandThoughts: boolean;
  onToggleExpandThoughts: () => void;
  wsState: WsState;
  onPatch: (patch: { title?: string; profileId?: string; model?: string | null; permissionMode?: "prompt" | "auto" }) => void;
}) {
  return (
    <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-scrim)] px-4 py-2 backdrop-blur-md">
      <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
      <input
        key={thread.id}
        defaultValue={thread.title}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== thread.title) onPatch({ title: v });
        }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="min-w-[140px] flex-1 rounded-md bg-transparent px-1.5 py-1 text-sm font-medium text-[var(--foreground)] outline-none transition hover:bg-[var(--state-hover)] focus:bg-[var(--state-hover)]"
        title="Thread title"
      />

      <Select
        aria-label="Profile"
        value={thread.profileId}
        onChange={(e) => {
          const pid = e.target.value;
          const prof = profiles.find((p) => p.id === pid);
          onPatch({ profileId: pid, ...(prof?.defaultModel ? { model: prof.defaultModel } : {}) });
        }}
        className="max-w-[240px]"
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
      </Select>

      <Select
        aria-label="Model"
        value={thread.model ?? ""}
        onChange={(e) => onPatch({ model: e.target.value || null })}
        className="max-w-[210px]"
      >
        <option value="">{activeProfile?.defaultModel ? `Default (${activeProfile.defaultModel})` : "Profile default"}</option>
        {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        {thread.model && !models.some((m) => m.id === thread.model) ? (
          <option value={thread.model}>{thread.model}</option>
        ) : null}
      </Select>

      <div className="flex overflow-hidden rounded-md border border-[var(--border)] text-xs" role="group" aria-label="Permission mode">
        {(["prompt", "auto"] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            onClick={() => onPatch({ permissionMode: mode })}
            className={cn(
              "cursor-pointer px-2 py-1 transition",
              thread.permissionMode === mode
                ? "bg-[var(--surface-selected)] font-medium text-[var(--foreground)]"
                : "bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
            )}
            title={mode === "prompt" ? "Ask before tools" : "Auto-approve tools"}
          >
            {mode === "prompt" ? "Ask" : "Auto"}
          </button>
        ))}
      </div>

      <Button
        variant={expandThoughts ? "secondary" : "outline"}
        size="sm"
        className={cn(expandThoughts && "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]")}
        onClick={onToggleExpandThoughts}
        title="Keep all thought blocks expanded"
      >
        <Sparkles className="h-3 w-3" />
        <span>Thoughts</span>
      </Button>

      {activeProject ? (
        <Badge variant="accent" className="hidden max-w-[180px] font-mono xl:inline-flex" title={activeProject.rootPath}>
          <Folder className="h-3 w-3 shrink-0" />
          <span className="truncate">{activeProject.name}</span>
        </Badge>
      ) : null}

      <span
        className={cn("inline-flex items-center gap-1 text-[11px]", wsState === "open" ? "text-[var(--success)]" : "text-[var(--warning-text)]")}
        title={`WebSocket: ${wsState}`}
      >
        <span className={cn("h-1.5 w-1.5 rounded-full", wsState === "open" ? "bg-[var(--success)]" : "bg-[var(--warning)]")} />
        <span>{wsState}</span>
      </span>
    </header>
  );
}
