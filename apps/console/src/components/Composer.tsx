import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ArrowUp,
  Bookmark,
  Check,
  FileText,
  ImagePlus,
  ListPlus,
  Mic,
  MicOff,
  MousePointerClick,
  Plus,
  Square,
  Wand2,
  X,
} from "lucide-react";
import type { ProfileDiscovery, ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import { api, isMissingEndpoint } from "../api.js";
import {
  fileToBase64,
  fileToDraftAttachment,
  formatBytes,
  type DraftAttachment,
} from "../lib/attachments.js";
import {
  applyComposerTrigger,
  buildMentionItems,
  buildSlashItems,
  filterComposerItems,
  parseComposerTrigger,
  type ComposerPaletteItem,
  type ComposerTrigger,
} from "../lib/composerPalette.js";
import { BUILTIN_SKILLS } from "../lib/prompts.js";
import type { AttachedUiContextChip } from "../lib/uiContextChip.js";
import { useVoiceInput } from "../state/useVoiceInput.js";
import { SavedPromptsDialog, SkillsDialog } from "./ComposerDialogs.js";
import { ComposerPalette } from "./ComposerPalette.js";
import { ModelSelector } from "./ModelSelector.js";
import { Button } from "./ui/button.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { shouldAcceptNextPromptOnTab } from "../lib/threadSettings.js";
import { cn } from "../lib/cn.js";

/**
 * Phase T9 D3 — one structured UI-context chip above the textarea. Renders a
 * cropped thumbnail when a screenshot exists, otherwise the honest DOM/CSS
 * summary (T3 #10366 partial-safe guarantee); click opens a preview popover
 * (selector, React source, styles, errors); X removes it.
 */
function UiContextChipRow({
  chip,
  onRemove,
}: {
  chip: AttachedUiContextChip;
  onRemove: (id: string) => void;
}) {
  const screenshot = chip.screenshot?.dataUrl ?? null;
  const source = chip.reactSource;
  return (
    <span className="inline-flex max-w-[280px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--canvas)] px-1.5 py-1 text-xs text-[var(--foreground)]">
      <Popover>
        <PopoverTrigger className="flex min-w-0 cursor-pointer items-center gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded">
          {screenshot ? (
            <img src={screenshot} alt="" className="h-5 w-5 shrink-0 rounded object-cover" />
          ) : (
            <MousePointerClick className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
          )}
          <span className="min-w-0 truncate font-mono text-[11px]" title={chip.selector}>
            {chip.selector}
          </span>
          {source ? (
            <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]" title={`${source.file}:${source.line}`}>
              {source.component ? `<${source.component}> ` : ""}
              {source.file.split("/").pop()}:{source.line}
            </span>
          ) : null}
          {chip.screenshot?.skippedReason || chip.screenshot?.error ? (
            <span className="shrink-0 text-[9.5px] text-[var(--subtle-foreground)]" title="Screenshot unavailable — DOM/CSS summary attached instead">
              no&nbsp;shot
            </span>
          ) : null}
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-80 space-y-2 p-3">
          <div className="text-xs font-medium text-[var(--foreground)]">
            {chip.kind === "region" ? "UI Region" : "UI Element"}: <span className="font-mono">{chip.selector}</span>
          </div>
          {chip.url ? (
            <div className="truncate text-[11px] text-[var(--muted-foreground)]" title={chip.url}>
              {chip.url} ({chip.viewport.width}×{chip.viewport.height})
            </div>
          ) : null}
          {source ? (
            <div className="text-[11px] text-[var(--muted-foreground)]">
              React source: <span className="font-mono">{source.file}:{source.line}{source.column ? `:${source.column}` : ""}</span>
            </div>
          ) : null}
          {Object.keys(chip.computedStyles).length > 0 ? (
            <div className="max-h-32 overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[10px] text-[var(--readback-foreground)]">
              {Object.entries(chip.computedStyles).map(([k, v]) => (
                <div key={k} className="truncate" title={`${k}: ${v}`}>{k}: {v}</div>
              ))}
            </div>
          ) : null}
          {chip.errors.length > 0 ? (
            <div className="rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] p-2 text-[10.5px] text-[var(--destructive-text)]">
              {chip.errors.map((err, i) => (
                <div key={i} className="truncate" title={err}>{err}</div>
              ))}
            </div>
          ) : null}
          {chip.outerHtml ? (
            <pre className="max-h-24 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[10px] text-[var(--readback-foreground)]">{chip.outerHtml}</pre>
          ) : null}
          <p className="text-[10px] text-[var(--subtle-foreground)]">
            Sent with your next message as a token-lean UI context block.
          </p>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        onClick={() => onRemove(chip.id)}
        aria-label={`Remove UI context chip ${chip.selector}`}
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Slash actions the parent shell can run for the active thread. */
export type ComposerThreadCommand = "compact" | "reset" | "export";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  onQueue,
  isRunning,
  model,
  profiles,
  activeProfileId,
  discoveries,
  discoverLoading,
  effort,
  onOpenModelSelector,
  onSelectModel,
  onEffortChange,
  attachments,
  onAttachmentsChange,
  uiContextChips = [],
  onRemoveUiContextChip,
  threadId = null,
  threads = [],
  projectId = null,
  onRunCommand,
  focusToken = 0,
  suggestNextPrompt = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  /** Queue/steer while streaming: Enter (or the Queue button) enqueues instead of blocking. */
  onQueue?: (text: string) => void;
  isRunning: boolean;
  model: string;
  profiles: ProfileRecord[];
  activeProfileId: string | null;
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  effort: string | null;
  onOpenModelSelector: () => void;
  onSelectModel: (selection: { profileId: string; model: string; effort: string | null }) => void;
  onEffortChange: (effort: string | null) => void;
  attachments: DraftAttachment[];
  /** Accepts a plain array or a functional updater (async upload results merge safely). */
  onAttachmentsChange: (next: DraftAttachment[] | ((prev: DraftAttachment[]) => DraftAttachment[])) => void;
  /** Phase T9 D3: structured UI-context chips (Element Picker) attached to the draft. */
  uiContextChips?: readonly AttachedUiContextChip[];
  /** Removes one UI-context chip (removable visual chip, not raw text). */
  onRemoveUiContextChip?: (id: string) => void;
  /** Active thread id — enables server attachment uploads + thread commands. */
  threadId?: string | null;
  /** Threads offered by the `@thread` mention palette. */
  threads?: readonly ThreadRecord[];
  /** Active project — feeds the `@file` palette (threads-only when unavailable). */
  projectId?: string | null;
  /** Runs compact/reset/export for the active thread from the `/` palette. */
  onRunCommand?: (command: ComposerThreadCommand) => void;
  /** Increment to focus the textarea (Edit & resend from the timeline). */
  focusToken?: number;
  /** When enabled, fetches a predicted next prompt when idle with an empty composer (`Tab` accepts). */
  suggestNextPrompt?: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);

  // --- @ / slash autocomplete palette (blueprint §4.2.3) ---
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [paletteActive, setPaletteActive] = useState(0);
  const [serverSkills, setServerSkills] = useState<{ id: string; name: string; description?: string }[] | null>(null);
  const [projectFiles, setProjectFiles] = useState<{ path: string; name: string; isDirectory?: boolean }[] | null>(null);
  const pendingCaretRef = useRef<number | null>(null);

  const slashItems = useMemo<ComposerPaletteItem[]>(() => {
    const skills = serverSkills ?? BUILTIN_SKILLS.map((s) => ({ id: s.id, name: s.name, description: s.description }));
    return buildSlashItems(skills);
  }, [serverSkills]);

  const paletteItems = useMemo<ComposerPaletteItem[]>(() => {
    if (!trigger) return [];
    if (trigger.kind === "/") return filterComposerItems(slashItems, trigger.query);
    const mentionItems = buildMentionItems(
      threads.map((t) => ({ id: t.id, title: t.title })),
      projectFiles ?? [],
    );
    return filterComposerItems(mentionItems, trigger.query);
  }, [trigger, slashItems, threads, projectFiles]);

  useEffect(() => {
    setPaletteActive(0);
  }, [paletteItems.length, trigger?.start, trigger?.kind]);

  // Merge server skills once the palette first opens with "/" (graceful:
  // 404/501 keeps the BUILTIN_SKILLS fallback).
  useEffect(() => {
    if (trigger?.kind !== "/" || serverSkills !== null) return;
    let cancelled = false;
    void api
      .listSkills(projectId)
      .then((res) => {
        if (cancelled || !res.ok || !res.data) return;
        setServerSkills(res.data.map((s) => ({ id: s.name, name: s.name, ...(s.description ? { description: s.description } : {}) })));
      })
      .catch(() => { /* fallback stays */ });
    return () => { cancelled = true; };
  }, [trigger?.kind, projectId, serverSkills]);

  // Debounced @file search while the mention palette is open (threads-only
  // when the endpoint is unavailable — never an error).
  useEffect(() => {
    if (trigger?.kind !== "@" || !projectId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .projectFiles(projectId, trigger.query, 50)
        .then((res) => {
          if (cancelled) return;
          setProjectFiles(res.ok && res.data ? res.data : []);
        })
        .catch(() => { if (!cancelled) setProjectFiles([]); });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [trigger?.kind, trigger?.query, projectId]);

  // Parse against the text the event carried (the `value` prop is still the
  // pre-change render inside `onChange`), falling back to the current prop.
  const syncTrigger = useCallback((text: string, caret: number | null) => {
    const el = textareaRef.current;
    const pos = caret ?? el?.selectionStart ?? text.length;
    setTrigger(parseComposerTrigger(text, pos));
  }, []);

  const closePalette = useCallback(() => setTrigger(null), []);

  const acceptPaletteItem = useCallback(
    (item: ComposerPaletteItem) => {
      const active = trigger;
      if (!active) return;
      if (item.action) {
        // Action command: strip the token, run the action.
        onChange(applyComposerTrigger(value, active, ""));
        closePalette();
        if (item.action === "prompts") setPromptsOpen(true);
        else if (item.action === "skills") setSkillsOpen(true);
        else if (item.action === "clear") {
          for (const att of attachments) {
            if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
          }
          onAttachmentsChange([]);
        }
        else if (onRunCommand) onRunCommand(item.action);
        return;
      }
      // Insert item: replace the token; avoid doubling a trailing space.
      const remainder = value.slice(active.end);
      let insert = item.insert;
      if (insert.endsWith(" ") && remainder.startsWith(" ")) insert = insert.slice(0, -1);
      const next = applyComposerTrigger(value, active, insert);
      pendingCaretRef.current = active.start + insert.length;
      onChange(next);
      closePalette();
    },
    [trigger, value, onChange, closePalette, onAttachmentsChange, onRunCommand],
  );

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger && paletteItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setPaletteActive((i) => (i + 1) % paletteItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setPaletteActive((i) => (i - 1 + paletteItems.length) % paletteItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const item = paletteItems[paletteActive];
        if (item) acceptPaletteItem(item);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closePalette();
        return;
      }
    }
    if (
      shouldAcceptNextPromptOnTab({
        key: e.key,
        value,
        suggestion: nextPromptSuggestion,
        paletteOpen: Boolean(trigger && paletteItems.length > 0),
      })
    ) {
      e.preventDefault();
      onChange(nextPromptSuggestion!);
      setNextPromptSuggestion(null);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!canSend) return;
      if (isRunning && onQueue) onQueue(value.trim());
      else onSend();
    }
  };

  // Place the caret where a palette insertion ended.
  useEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;
    pendingCaretRef.current = null;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const pos = Math.min(caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [value]);

  // Edit & resend: focus + caret at end when the token bumps.
  useEffect(() => {
    if (focusToken <= 0) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, [focusToken]);

  const voice = useVoiceInput((transcript) => {
    onChange(value.trim() ? `${value.trimEnd()} ${transcript}` : transcript);
  });

  // --- Attachments: file picker, drag & drop, clipboard paste (§4.2.4) ---
  const [dragOver, setDragOver] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [nextPromptSuggestion, setNextPromptSuggestion] = useState<string | null>(null);
  const lastSuggestedKeyRef = useRef<string | null>(null);

  // Fetch predicted next prompt when enabled, thread is idle, and composer is empty.
  useEffect(() => {
    if (!suggestNextPrompt || !threadId || isRunning || value.length > 0) {
      if (isRunning) setNextPromptSuggestion(null);
      return;
    }
    const key = `${threadId}:idle`;
    if (lastSuggestedKeyRef.current === key) return;
    lastSuggestedKeyRef.current = key;
    let cancelled = false;
    void api
      .suggestNextPrompt(threadId)
      .then((res) => {
        if (!cancelled) setNextPromptSuggestion(res.suggestion);
      })
      .catch(() => {
        if (!cancelled) setNextPromptSuggestion(null);
      });
    return () => {
      cancelled = true;
    };
  }, [suggestNextPrompt, threadId, isRunning, value.length]);

  useEffect(() => {
    if (isRunning) lastSuggestedKeyRef.current = null;
  }, [isRunning]);

  const uploadAttachments = useCallback(
    async (list: readonly DraftAttachment[]) => {
      if (!threadId) return;
      const pending = list.filter((a) => a.sourceFile && !a.uploaded);
      if (pending.length === 0) return;
      let missing = false;
      let failed = false;
      const uploadedIds = new Set<string>();
      for (const att of pending) {
        try {
          const dataBase64 = await fileToBase64(att.sourceFile!);
          await api.uploadAttachment(threadId, { name: att.name, mimeType: att.mimeType, dataBase64 });
          uploadedIds.add(att.id);
        } catch (e: unknown) {
          if (isMissingEndpoint(e)) missing = true;
          else failed = true;
        }
      }
      if (uploadedIds.size > 0) {
        // Functional update: concurrent removals/edits are never resurrected.
        onAttachmentsChange((prev) => prev.map((a) => (uploadedIds.has(a.id) ? { ...a, uploaded: true } : a)));
      }
      if (missing) setUploadNote("Attachment upload is not available on this server — files stay as inline notes in the message.");
      else if (failed) setUploadNote("Some attachments could not be uploaded; they will be described inline instead.");
      else setUploadNote(null);
    },
    [threadId, onAttachmentsChange],
  );

  const addFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) return;
      const added = await Promise.all(files.map(fileToDraftAttachment));
      // Functional append: two rapid drops/pastes never clobber each other.
      onAttachmentsChange((prev) => [...prev, ...added]);
      void uploadAttachments(added);
    },
    [onAttachmentsChange, uploadAttachments],
  );

  const handleFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    await addFiles(files);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    void addFiles(Array.from(e.dataTransfer.files));
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  };

  const removeAttachment = (id: string) => {
    const target = attachments.find((a) => a.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    onAttachmentsChange((prev) => prev.filter((a) => a.id !== id));
  };

  const insertSnippet = (snippet: string) => {
    onChange(value.trim() ? `${value.trimEnd()}\n\n${snippet}` : snippet);
  };

  const canSend = value.trim().length > 0 || attachments.length > 0 || uiContextChips.length > 0;

  return (
    <div className="bg-[var(--canvas)] px-4 py-3">
      <div className="mx-auto max-w-3xl">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,*/*"
          className="hidden"
          onChange={(e) => void handleFiles(e)}
        />

        <div
          className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 shadow-xs transition"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={handleDrop}
        >
          {dragOver ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--ring)] bg-[var(--surface-scrim)]">
              <span className="text-xs font-medium text-[var(--muted-foreground)]">Drop images or files to attach</span>
            </div>
          ) : null}

          {trigger ? (
            <ComposerPalette
              items={paletteItems}
              activeIndex={paletteActive}
              onSelect={acceptPaletteItem}
              onHover={setPaletteActive}
            />
          ) : null}

          {uiContextChips.length > 0 && onRemoveUiContextChip ? (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1">
              {uiContextChips.map((chip) => (
                <UiContextChipRow key={chip.id} chip={chip} onRemove={onRemoveUiContextChip} />
              ))}
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--foreground)]"
                >
                  {att.previewUrl ? (
                    <img src={att.previewUrl} alt={att.name} className="h-5 w-5 rounded object-cover" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                  )}
                  <span className="truncate">{att.name}</span>
                  <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">{formatBytes(att.size)}</span>
                  {att.uploaded ? (
                    <Check className="h-3 w-3 shrink-0 text-[var(--success)]" aria-label="Uploaded" />
                  ) : null}
                  <button
                    type="button"
                    className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                    onClick={() => removeAttachment(att.id)}
                    aria-label={`Remove ${att.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              syncTrigger(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={handleTextareaKeyDown}
            onKeyUp={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                syncTrigger(value, (e.target as HTMLTextAreaElement).selectionStart);
              }
            }}
            onClick={(e) => syncTrigger(value, (e.target as HTMLTextAreaElement).selectionStart)}
            onBlur={() => {
              // Keep the palette alive for mouse clicks inside it (handled via
              // onMouseDown); a real blur elsewhere closes it.
              closePalette();
            }}
            onPaste={handlePaste}
            rows={Math.min(6, Math.max(2, value.split("\n").length))}
            placeholder={
              voice.listening
                ? "Listening… speak now"
                : nextPromptSuggestion && !isRunning
                  ? `${nextPromptSuggestion}  (Tab to accept)`
                  : isRunning && onQueue
                    ? "Message… (Enter to queue, Shift+Enter for newline)"
                    : "Message… (Enter to send, @ for files/threads, / for commands)"
            }
            className="w-full resize-none bg-transparent px-2 py-1 text-sm text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none"
          />

          <div className="mt-1 flex items-center justify-between gap-2 px-1">
            {/* Left controls: + Add menu + Model selector */}
            <div className="flex min-w-0 items-center gap-1.5">
              <Menu>
                <MenuTrigger
                  aria-label="Add attachment, prompt, or skill"
                  title="Add image/file, saved prompt, or skill"
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-transparent text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <Plus className="h-4 w-4" />
                </MenuTrigger>
                <MenuContent side="top" align="start">
                  <MenuItem onClick={() => fileInputRef.current?.click()}>
                    <ImagePlus className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                    <span>Add image or file</span>
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem onClick={() => setPromptsOpen(true)}>
                    <Bookmark className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                    <span>Saved prompts</span>
                  </MenuItem>
                  <MenuItem onClick={() => setSkillsOpen(true)}>
                    <Wand2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                    <span>Skills &amp; workflows</span>
                  </MenuItem>
                </MenuContent>
              </Menu>

              <ModelSelector
                profiles={profiles}
                activeProfileId={activeProfileId}
                activeModel={model || null}
                discoveries={discoveries}
                discoverLoading={discoverLoading}
                effort={effort}
                onOpenModelSelector={onOpenModelSelector}
                onSelectModel={onSelectModel}
                onEffortChange={onEffortChange}
              />
            </div>

            {/* Right controls: Voice input + Queue / Send / Kill */}
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant={voice.listening ? "destructive" : "ghost"}
                size="icon"
                className={cn("rounded-xl", voice.listening && "animate-pulse")}
                onClick={voice.toggle}
                disabled={!voice.supported}
                title={
                  !voice.supported
                    ? "Voice input not supported in this browser"
                    : voice.listening
                      ? "Stop listening"
                      : "Voice input"
                }
                aria-label={voice.listening ? "Stop voice input" : "Start voice input"}
              >
                {voice.listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </Button>

              {isRunning ? (
                <>
                  {onQueue && canSend ? (
                    <Button
                      variant="secondary"
                      size="icon"
                      className="rounded-xl"
                      onClick={() => onQueue(value.trim())}
                      title="Queue message (sends when the current turn ends)"
                      aria-label="Queue message"
                    >
                      <ListPlus className="h-4 w-4" />
                    </Button>
                  ) : null}
                  <Button
                    variant="default"
                    size="icon"
                    className="rounded-xl"
                    onClick={onStop}
                    title="Stop (kill turn)"
                    aria-label="Stop"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </Button>
                </>
              ) : (
                <Button
                  variant="default"
                  size="icon"
                  className="rounded-xl"
                  disabled={!canSend}
                  onClick={onSend}
                  title="Send"
                  aria-label="Send"
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </div>

        {voice.error ? (
          <div className="mt-1 px-2 text-[11px] text-[var(--destructive-text)]">{voice.error}</div>
        ) : null}
        {uploadNote ? (
          <div className="mt-1 px-2 text-[11px] text-[var(--subtle-foreground)]">{uploadNote}</div>
        ) : null}
      </div>

      <SavedPromptsDialog
        open={promptsOpen}
        draftText={value}
        onClose={() => setPromptsOpen(false)}
        onInsert={insertSnippet}
      />
      <SkillsDialog
        open={skillsOpen}
        projectId={projectId}
        onClose={() => setSkillsOpen(false)}
        onInsert={insertSnippet}
      />
    </div>
  );
}
