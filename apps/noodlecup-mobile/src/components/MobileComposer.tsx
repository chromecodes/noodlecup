import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Code2,
  Folder,
  Info,
  ListChecks,
  ListPlus,
  Plus,
  Shield,
  Square,
} from "lucide-react";
import type { ProfileRecord, ProjectRecord } from "@noodlecup/domain";
import { BottomSheet, EmptyState, IconButton, ListRow, Textarea } from "./ui/primitives.js";

const MIN_TEXTAREA_PX = 40;
const MAX_TEXTAREA_PX = 160;

export interface MobileComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onQueue?: () => void;
  onStop?: () => void;
  sending: boolean;
  running: boolean;
  draftMode: boolean;
  connected: boolean;
  profiles: ProfileRecord[];
  activeProfileId: string | null;
  activeModel: string | null;
  onSelectProfile?: (profileId: string) => void;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject?: (projectId: string | null) => void;
  permissionMode: string | null;
  onOpenInfo?: () => void;
  sendDisabled?: boolean;
}

export function MobileComposer({
  value,
  onChange,
  onSend,
  onQueue,
  onStop,
  sending,
  running,
  draftMode,
  connected,
  profiles,
  activeProfileId,
  activeModel,
  onSelectProfile,
  projects,
  activeProjectId,
  onSelectProject,
  permissionMode,
  onOpenInfo,
  sendDisabled = false,
}: MobileComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const hasDraft = value.trim().length > 0;
  const canPickProfile = draftMode && typeof onSelectProfile === "function";
  const canPickProject = draftMode && typeof onSelectProject === "function";

  // Auto-grow textarea between 40px and 160px on input and viewport changes.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const resize = () => {
      el.style.height = "auto";
      const next = Math.min(MAX_TEXTAREA_PX, Math.max(MIN_TEXTAREA_PX, el.scrollHeight));
      el.style.height = `${next}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [value]);

  const insertSnippet = (snippet: string) => {
    const next = value ? `${value}${value.endsWith("\n") ? "" : "\n"}${snippet}` : snippet;
    onChange(next);
    setPlusOpen(false);
    queueMicrotask(() => textareaRef.current?.focus());
  };

  const modelLabel = activeProfile
    ? activeModel || activeProfile.defaultModel || activeProfile.name
    : activeModel || (draftMode ? "Select profile" : "—");
  const profileSub = activeProfile && modelLabel !== activeProfile.name ? activeProfile.name : null;

  return (
    <div
      style={{
        width: "100%",
        paddingTop: 8,
        paddingBottom: "calc(10px + env(safe-area-inset-bottom))",
        background: "var(--canvas)",
      }}
    >
      <div style={{ width: "100%", maxWidth: 768, margin: "0 auto" }}>
        {/* Raised rounded-2xl composer card mirroring desktop Composer.tsx */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            minWidth: 0,
            borderRadius: 16,
            border: "1px solid var(--border)",
            background: "var(--surface-raised)",
            padding: "8px 10px 8px 10px",
            boxShadow: "var(--shadow-card)",
          }}
        >
          <Textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              // On hardware keyboards, Enter sends (Shift+Enter inserts newline).
              // Touch soft keyboards are left free for multi-line composition.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                const isCoarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
                if (!isCoarse) {
                  e.preventDefault();
                  if (running && hasDraft && onQueue) onQueue();
                  else if (!running && !sendDisabled) onSend();
                }
              }
            }}
            placeholder={
              draftMode
                ? "Ask anything…"
                : running
                  ? "Queue a follow-up…"
                  : "Message…"
            }
            aria-label="Message"
            rows={1}
            style={{
              background: "transparent",
              border: "none",
              borderRadius: 0,
              padding: "6px 4px",
              minHeight: MIN_TEXTAREA_PX,
              maxHeight: MAX_TEXTAREA_PX,
              height: MIN_TEXTAREA_PX,
              resize: "none",
              lineHeight: 1.45,
              fontSize: 15,
              outline: "none",
              boxShadow: "none",
              overflowY: "auto",
            }}
          />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            {/* Left controls: + menu & model/profile pill */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: "1 1 auto" }}>
              <IconButton
                label="Composer actions"
                size={38}
                variant="ghost"
                onClick={() => setPlusOpen(true)}
                style={{
                  borderRadius: 999,
                  background: "var(--surface-recessed)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                <Plus size={18} aria-hidden />
              </IconButton>

              <button
                type="button"
                className="nc-press"
                disabled={!canPickProfile && !onOpenInfo}
                aria-label={canPickProfile ? `Model: ${modelLabel} — tap to change` : `Model: ${modelLabel}`}
                onClick={() => {
                  if (canPickProfile) setProfileOpen(true);
                  else onOpenInfo?.();
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  minHeight: 36,
                  maxWidth: "100%",
                  minWidth: 0,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid var(--border-hairline)",
                  background: "var(--surface-recessed)",
                  color: "var(--foreground)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: canPickProfile || onOpenInfo ? "pointer" : "default",
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {profileSub ? `${profileSub} · ${modelLabel}` : modelLabel}
                </span>
                {canPickProfile ? (
                  <ChevronDown size={13} aria-hidden style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
                ) : null}
              </button>
            </div>

            {/* Right controls: Queue + Stop when running, ArrowUp Send when idle */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {running ? (
                <>
                  {hasDraft && onQueue ? (
                    <button
                      type="button"
                      className="nc-press"
                      disabled={sending}
                      onClick={onQueue}
                      aria-label="Queue message"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        height: 38,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: "1px solid var(--border-strong)",
                        background: "var(--surface-recessed)",
                        color: "var(--foreground)",
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: sending ? "default" : "pointer",
                        opacity: sending ? 0.5 : 1,
                      }}
                    >
                      <ListPlus size={15} aria-hidden />
                      Queue
                    </button>
                  ) : null}
                  <IconButton
                    label="Stop turn"
                    variant="destructive"
                    size={38}
                    onClick={() => onStop?.()}
                    style={{ borderRadius: 999 }}
                  >
                    <Square size={14} aria-hidden />
                  </IconButton>
                </>
              ) : (
                <IconButton
                  label={sending ? "Sending…" : "Send"}
                  variant="primary"
                  size={38}
                  disabled={sendDisabled || !hasDraft || sending}
                  onClick={onSend}
                  style={{ borderRadius: 999 }}
                >
                  <ArrowUp size={18} aria-hidden />
                </IconButton>
              )}
            </div>
          </div>
        </div>

        {/* Compact status bar beneath composer (mirrors desktop ComposerStatusBar.tsx) */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "6px 4px 0",
            fontSize: 11.5,
            color: "var(--muted-foreground)",
            minWidth: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: "1 1 auto" }}>
            {canPickProject ? (
              <button
                type="button"
                className="nc-press"
                onClick={() => setProjectOpen(true)}
                aria-label={`Project: ${activeProject?.name ?? "No project"} — tap to change`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  minWidth: 0,
                  maxWidth: "100%",
                  background: "none",
                  border: "none",
                  padding: "2px 4px",
                  borderRadius: 6,
                  color: activeProject ? "var(--muted-foreground)" : "var(--subtle-foreground)",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                <Folder size={12} aria-hidden style={{ flexShrink: 0, color: "var(--subtle-foreground)" }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeProject ? activeProject.name : "No project"}
                </span>
                <ChevronDown size={11} aria-hidden style={{ flexShrink: 0, color: "var(--subtle-foreground)" }} />
              </button>
            ) : (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  minWidth: 0,
                  color: activeProject ? "var(--muted-foreground)" : "var(--subtle-foreground)",
                }}
              >
                <Folder size={12} aria-hidden style={{ flexShrink: 0, color: "var(--subtle-foreground)" }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeProject ? activeProject.name : "No project"}
                </span>
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "1px 7px",
                borderRadius: 999,
                border: "1px solid var(--border-hairline)",
                background: "var(--surface-recessed)",
                color: "var(--readback-foreground)",
                fontSize: 11,
                fontWeight: 500,
              }}
            >
              <Shield size={11} aria-hidden style={{ opacity: 0.7 }} />
              {permissionMode ?? "prompt"}
            </span>
            {!connected ? (
              <span
                aria-label="Relay disconnected"
                title="Relay disconnected — reconnecting…"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 999,
                  background: "var(--warning)",
                  display: "inline-block",
                }}
              />
            ) : null}
          </div>
        </div>
      </div>

      {/* + actions sheet (honest, real actions only) */}
      {plusOpen ? (
        <BottomSheet title="Insert & actions" onClose={() => setPlusOpen(false)}>
          <div>
            <ListRow
              borderTop={false}
              title="Insert code block"
              subtitle="Add a fenced markdown code block at the cursor."
              leading={<Code2 size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={() => insertSnippet("```\n\n```")}
            />
            <ListRow
              title="Insert checklist"
              subtitle="Start a markdown task list item."
              leading={<ListChecks size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={() => insertSnippet("- [ ] ")}
            />
            {onOpenInfo ? (
              <ListRow
                title="Thread info"
                subtitle="View thread title, status, model, and event count."
                leading={<Info size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                onClick={() => { setPlusOpen(false); onOpenInfo(); }}
              />
            ) : null}
          </div>
        </BottomSheet>
      ) : null}

      {/* Profile / model picker sheet (live /api/profiles) */}
      {profileOpen && canPickProfile ? (
        <BottomSheet title="Choose profile" onClose={() => setProfileOpen(false)}>
          {profiles.length === 0 ? (
            <EmptyState title="No profiles available" body="Connect a profile on the host first — nothing is invented here." />
          ) : (
            <div>
              {profiles.map((p, i) => (
                <ListRow
                  key={p.id}
                  borderTop={i > 0}
                  title={<span style={p.id === activeProfileId ? { color: "var(--primary)" } : undefined}>{p.name}</span>}
                  subtitle={[p.harnessId, p.defaultModel].filter(Boolean).join(" · ") || undefined}
                  onClick={() => { onSelectProfile?.(p.id); setProfileOpen(false); }}
                  trailing={p.id === activeProfileId ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
                />
              ))}
            </div>
          )}
        </BottomSheet>
      ) : null}

      {/* Project picker sheet (draft threads, live /api/projects) */}
      {projectOpen && canPickProject ? (
        <BottomSheet title="Choose project" onClose={() => setProjectOpen(false)}>
          <div>
            <ListRow
              borderTop={false}
              title={<span style={activeProjectId === null ? { color: "var(--primary)" } : undefined}>No project</span>}
              subtitle="Start the thread without binding a workspace directory."
              onClick={() => { onSelectProject?.(null); setProjectOpen(false); }}
              trailing={activeProjectId === null ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
            />
            {projects.map((proj) => (
              <ListRow
                key={proj.id}
                title={<span style={proj.id === activeProjectId ? { color: "var(--primary)" } : undefined}>{proj.name}</span>}
                subtitle={proj.rootPath}
                onClick={() => { onSelectProject?.(proj.id); setProjectOpen(false); }}
                trailing={proj.id === activeProjectId ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
              />
            ))}
          </div>
        </BottomSheet>
      ) : null}
    </div>
  );
}
