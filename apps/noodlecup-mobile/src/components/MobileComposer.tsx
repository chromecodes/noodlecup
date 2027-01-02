import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  Folder,
  ImagePlus,
  ListPlus,
  Minimize2,
  Plus,
  Shield,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { PermissionMode, ProfileRecord, ProjectRecord } from "@noodlecup/domain";
import {
  contextToneVar,
  formatBytes,
  formatContextPillLabel,
  formatPermissionMode,
  type PendingAttachmentDraft,
  type ThreadContextInfo,
} from "../lib/threadHelpers.js";
import type { RelayClient } from "../transport/relayClient.js";
import {
  ContextActionsSheet,
  PermissionModeSheet,
  SavedPromptsSheet,
  SkillsSheet,
} from "./ComposerExtrasSheets.js";
import { ModelPickerSheet, type ModelSelection } from "./ModelPickerSheet.js";
import { BottomSheet, IconButton, ListRow, Textarea } from "./ui/primitives.js";

const MIN_TEXTAREA_PX = 40;
const MAX_TEXTAREA_PX = 160;

export interface ComposerQueueItem {
  id: string;
  text: string;
}

export interface MobileComposerProps {
  client: RelayClient;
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
  activeEffort: string | null;
  onSelectModel: (selection: ModelSelection) => void;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject?: (projectId: string | null) => void;
  permissionMode: PermissionMode;
  onSelectPermissionMode?: (mode: PermissionMode) => void;
  contextInfo: ThreadContextInfo | null;
  contextBusy?: boolean;
  onCompact?: () => void;
  onResetWithHandoff?: () => void;
  onResetClean?: () => void;
  queueItems?: ComposerQueueItem[];
  onRemoveQueueItem?: (itemId: string) => void;
  attachments?: PendingAttachmentDraft[];
  onAddFiles?: (files: FileList) => void;
  onRemoveAttachment?: (localId: string) => void;
  sendDisabled?: boolean;
}

export function MobileComposer({
  client,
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
  activeEffort,
  onSelectModel,
  projects,
  activeProjectId,
  onSelectProject,
  permissionMode,
  onSelectPermissionMode,
  contextInfo,
  contextBusy = false,
  onCompact,
  onResetWithHandoff,
  onResetClean,
  queueItems = [],
  onRemoveQueueItem,
  attachments = [],
  onAddFiles,
  onRemoveAttachment,
  sendDisabled = false,
}: MobileComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const hasDraft = value.trim().length > 0 || attachments.length > 0;
  const canPickProject = draftMode && typeof onSelectProject === "function";
  const canPickPermission = typeof onSelectPermissionMode === "function";
  const canOpenContext = !draftMode && (typeof onCompact === "function" || typeof onResetWithHandoff === "function");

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
    queueMicrotask(() => textareaRef.current?.focus());
  };

  const modelLabel = activeProfile
    ? activeModel || activeProfile.defaultModel || activeProfile.name
    : activeModel || (draftMode ? "Select model" : "—");
  const profileSub = activeProfile && modelLabel !== activeProfile.name ? activeProfile.name : null;
  const effortSuffix = activeEffort ? ` · ${activeEffort}` : "";

  const ctxLabel = formatContextPillLabel(contextInfo);
  const ctxTone = contextToneVar(contextInfo?.usedPct);

  return (
    <div
      style={{
        width: "100%",
        paddingTop: 6,
        paddingBottom: "calc(10px + env(safe-area-inset-bottom))",
        background: "var(--canvas)",
      }}
    >
      {/* Hidden file input for attachments */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0 && onAddFiles) {
            onAddFiles(e.target.files);
          }
          e.target.value = "";
        }}
      />

      <div style={{ width: "100%", maxWidth: 768, margin: "0 auto" }}>
        {/* Queue bar above composer card */}
        {queueItems.length > 0 ? (
          <div
            style={{
              marginBottom: 6,
              borderRadius: 12,
              border: "1px solid var(--border-hairline)",
              background: "var(--surface-recessed)",
              padding: "6px 8px",
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--subtle-foreground)", padding: "0 2px" }}>
              Queued ({queueItems.length})
            </div>
            {queueItems.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12.5,
                  color: "var(--muted-foreground)",
                  padding: "2px 2px",
                }}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.text}
                </span>
                {onRemoveQueueItem ? (
                  <button
                    type="button"
                    aria-label="Remove queued message"
                    onClick={() => onRemoveQueueItem(item.id)}
                    style={{
                      background: "none",
                      border: "none",
                      color: "var(--subtle-foreground)",
                      cursor: "pointer",
                      padding: 2,
                      display: "inline-flex",
                    }}
                  >
                    <X size={13} aria-hidden />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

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
          {/* Attachment chips above textarea */}
          {attachments.length > 0 ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "2px 2px 4px" }}>
              {attachments.map((att) => {
                const isImage = att.mimeType.startsWith("image/") && att.previewUrl;
                return (
                  <div
                    key={att.localId}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      maxWidth: 210,
                      borderRadius: 10,
                      border: "1px solid var(--border-hairline)",
                      background: "var(--surface-recessed)",
                      padding: isImage ? "3px 6px 3px 3px" : "4px 6px 4px 8px",
                      fontSize: 12,
                      color: "var(--foreground)",
                    }}
                  >
                    {isImage ? (
                      <img
                        src={att.previewUrl}
                        alt={att.name}
                        style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 6, flexShrink: 0 }}
                      />
                    ) : (
                      <FileText size={14} aria-hidden style={{ color: "var(--subtle-foreground)", flexShrink: 0 }} />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                        {att.name}
                      </div>
                      <div className="tnum" style={{ fontSize: 10.5, color: "var(--subtle-foreground)" }}>
                        {formatBytes(att.sizeBytes)}
                      </div>
                    </div>
                    {onRemoveAttachment ? (
                      <button
                        type="button"
                        aria-label={`Remove ${att.name}`}
                        onClick={() => onRemoveAttachment(att.localId)}
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--subtle-foreground)",
                          cursor: "pointer",
                          padding: 2,
                          display: "inline-flex",
                        }}
                      >
                        <X size={13} aria-hidden />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          <Textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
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
              fontSize: 14,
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
            {/* Left controls: + menu & model/profile/effort trigger */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: "1 1 auto" }}>
              <IconButton
                label="Composer actions"
                size={32}
                variant="ghost"
                onClick={() => setPlusOpen(true)}
                style={{
                  borderRadius: 10,
                  background: "transparent",
                  border: "1px solid var(--border-hairline)",
                  color: "var(--muted-foreground)",
                }}
              >
                <Plus size={16} aria-hidden />
              </IconButton>

              <button
                type="button"
                className="nc-press"
                aria-label={`Model: ${modelLabel} — tap to change`}
                onClick={() => setModelOpen(true)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  minHeight: 30,
                  maxWidth: "100%",
                  minWidth: 0,
                  padding: "0 8px",
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "var(--muted-foreground)",
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {profileSub ? `${profileSub} · ${modelLabel}${effortSuffix}` : `${modelLabel}${effortSuffix}`}
                </span>
                <ChevronDown size={13} aria-hidden style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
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
                        height: 32,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "1px solid var(--border-strong)",
                        background: "var(--surface-recessed)",
                        color: "var(--foreground)",
                        fontSize: 12.5,
                        fontWeight: 600,
                        cursor: sending ? "default" : "pointer",
                        opacity: sending ? 0.5 : 1,
                      }}
                    >
                      <ListPlus size={14} aria-hidden />
                      Queue
                    </button>
                  ) : null}
                  <IconButton
                    label="Stop turn"
                    variant="destructive"
                    size={32}
                    onClick={() => onStop?.()}
                    style={{ borderRadius: 10 }}
                  >
                    <Square size={13} aria-hidden />
                  </IconButton>
                </>
              ) : (
                <IconButton
                  label={sending ? "Sending…" : "Send"}
                  variant="primary"
                  size={32}
                  disabled={sendDisabled || !hasDraft || sending}
                  onClick={onSend}
                  style={{ borderRadius: 10 }}
                >
                  <ArrowUp size={16} aria-hidden />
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
            gap: 8,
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

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {/* Permission mode selector */}
            <button
              type="button"
              className="nc-press"
              disabled={!canPickPermission}
              onClick={() => { if (canPickPermission) setPermOpen(true); }}
              aria-label={`Permission mode: ${formatPermissionMode(permissionMode)}`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 7px",
                borderRadius: 999,
                border: "1px solid var(--border-hairline)",
                background: "var(--surface-recessed)",
                color: "var(--readback-foreground)",
                fontSize: 11,
                fontWeight: 500,
                cursor: canPickPermission ? "pointer" : "default",
              }}
            >
              <Shield size={11} aria-hidden style={{ opacity: 0.7 }} />
              {formatPermissionMode(permissionMode)}
            </button>

            {/* Context meter pill */}
            {!draftMode ? (
              <button
                type="button"
                className="nc-press tnum"
                disabled={!canOpenContext}
                onClick={() => { if (canOpenContext) setContextOpen(true); }}
                aria-label={`Context usage: ${ctxLabel} — tap for compact or handoff`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 7px",
                  borderRadius: 999,
                  border: "1px solid var(--border-hairline)",
                  background: "var(--surface-recessed)",
                  color: ctxTone,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: canOpenContext ? "pointer" : "default",
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: ctxTone,
                    display: "inline-block",
                  }}
                />
                {ctxLabel}
              </button>
            ) : null}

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

      {/* + actions sheet mirroring desktop Composer.tsx */}
      {plusOpen ? (
        <BottomSheet title="Insert & actions" onClose={() => setPlusOpen(false)}>
          <div>
            {onAddFiles ? (
              <ListRow
                borderTop={false}
                title="Add image or file"
                subtitle="Attach up to 120 KiB base64 over the E2EE relay."
                leading={<ImagePlus size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                onClick={() => { setPlusOpen(false); fileInputRef.current?.click(); }}
              />
            ) : null}
            <ListRow
              borderTop={Boolean(onAddFiles)}
              title="Saved prompts"
              subtitle="Insert or create a reusable prompt."
              leading={<BookOpen size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={() => { setPlusOpen(false); setPromptsOpen(true); }}
            />
            <ListRow
              title="Skills & workflows"
              subtitle="Browse host and project skills."
              leading={<Terminal size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={() => { setPlusOpen(false); setSkillsOpen(true); }}
            />
            {!draftMode && onCompact ? (
              <ListRow
                title="Compact context"
                subtitle="Summarize history in place (/compact)."
                leading={<Minimize2 size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                onClick={contextBusy ? undefined : () => { setPlusOpen(false); onCompact(); }}
              />
            ) : null}
            {!draftMode && (onResetWithHandoff || onResetClean) ? (
              <ListRow
                title="Reset / Handoff context"
                subtitle="Manage context window or switch providers with a handoff."
                leading={<ArrowLeftRight size={17} aria-hidden style={{ color: "var(--primary)" }} />}
                onClick={() => { setPlusOpen(false); setContextOpen(true); }}
              />
            ) : null}
          </div>
        </BottomSheet>
      ) : null}

      {/* Full provider, model & effort picker */}
      {modelOpen ? (
        <ModelPickerSheet
          client={client}
          connected={connected}
          profiles={profiles}
          activeProfileId={activeProfileId}
          activeModel={activeModel}
          activeEffort={activeEffort}
          onSelect={onSelectModel}
          onClose={() => setModelOpen(false)}
        />
      ) : null}

      {/* Saved prompts sheet */}
      {promptsOpen ? (
        <SavedPromptsSheet
          client={client}
          connected={connected}
          onInsert={insertSnippet}
          onClose={() => setPromptsOpen(false)}
        />
      ) : null}

      {/* Skills sheet */}
      {skillsOpen ? (
        <SkillsSheet
          client={client}
          connected={connected}
          projectId={activeProjectId}
          onInsert={insertSnippet}
          onClose={() => setSkillsOpen(false)}
        />
      ) : null}

      {/* Permission mode sheet */}
      {permOpen && canPickPermission ? (
        <PermissionModeSheet
          value={permissionMode}
          onSelect={(mode) => onSelectPermissionMode?.(mode)}
          onClose={() => setPermOpen(false)}
        />
      ) : null}

      {/* Context actions sheet */}
      {contextOpen && canOpenContext ? (
        <ContextActionsSheet
          contextInfo={contextInfo}
          busy={contextBusy}
          onCompact={() => onCompact?.()}
          onResetWithHandoff={() => onResetWithHandoff?.()}
          onResetClean={() => onResetClean?.()}
          onSwitchModel={() => setModelOpen(true)}
          onClose={() => setContextOpen(false)}
        />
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
