import { useRef, useState, type ChangeEvent } from "react";
import {
  ArrowUp,
  Bookmark,
  ChevronDown,
  FileText,
  ImagePlus,
  Mic,
  MicOff,
  Plus,
  Square,
  Wand2,
  X,
} from "lucide-react";
import {
  fileToDraftAttachment,
  formatBytes,
  type DraftAttachment,
} from "../lib/attachments.js";
import { useVoiceInput } from "../state/useVoiceInput.js";
import { SavedPromptsDialog, SkillsDialog } from "./ComposerDialogs.js";
import { Button } from "./ui/button.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.js";
import { cn } from "../lib/cn.js";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  isRunning,
  model,
  defaultModel,
  models,
  onModelChange,
  attachments,
  onAttachmentsChange,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  isRunning: boolean;
  model: string;
  defaultModel?: string | null;
  models: Array<{ id: string; label: string }>;
  onModelChange: (model: string | null) => void;
  attachments: DraftAttachment[];
  onAttachmentsChange: (next: DraftAttachment[]) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);

  const voice = useVoiceInput((transcript) => {
    onChange(value.trim() ? `${value.trimEnd()} ${transcript}` : transcript);
  });

  const handleFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    const added = await Promise.all(files.map(fileToDraftAttachment));
    onAttachmentsChange([...attachments, ...added]);
  };

  const removeAttachment = (id: string) => {
    const target = attachments.find((a) => a.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    onAttachmentsChange(attachments.filter((a) => a.id !== id));
  };

  const insertSnippet = (snippet: string) => {
    onChange(value.trim() ? `${value.trimEnd()}\n\n${snippet}` : snippet);
  };

  const canSend = value.trim().length > 0 || attachments.length > 0;

  return (
    <div className="border-t border-[var(--border-hairline)] bg-[var(--canvas)] px-4 py-3">
      <div className="mx-auto max-w-3xl">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,*/*"
          className="hidden"
          onChange={(e) => void handleFiles(e)}
        />

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 shadow-xs transition focus-within:border-[var(--ring)]">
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
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (canSend && !isRunning) onSend();
              }
            }}
            rows={Math.min(6, Math.max(2, value.split("\n").length))}
            placeholder={voice.listening ? "Listening… speak now" : "Message… (Enter to send, Shift+Enter for newline)"}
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

              <div className="relative flex min-w-0 items-center">
                <select
                  aria-label="Model"
                  value={model}
                  onChange={(e) => onModelChange(e.target.value || null)}
                  className="h-8 max-w-[240px] cursor-pointer appearance-none truncate rounded-xl border border-transparent bg-transparent pl-2.5 pr-7 text-xs font-medium text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus:border-[var(--ring)]"
                >
                  <option value="">{defaultModel ? `Default (${defaultModel})` : "Profile default model"}</option>
                  {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  {model && !models.some((m) => m.id === model) ? (
                    <option value={model}>{model}</option>
                  ) : null}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-[var(--subtle-foreground)]" />
              </div>
            </div>

            {/* Right controls: Voice input + Send / Kill */}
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
                <Button
                  variant="destructiveSolid"
                  size="icon"
                  className="rounded-xl"
                  onClick={onStop}
                  title="Stop (kill turn)"
                  aria-label="Stop"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </Button>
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
      </div>

      <SavedPromptsDialog
        open={promptsOpen}
        draftText={value}
        onClose={() => setPromptsOpen(false)}
        onInsert={insertSnippet}
      />
      <SkillsDialog
        open={skillsOpen}
        onClose={() => setSkillsOpen(false)}
        onInsert={insertSnippet}
      />
    </div>
  );
}
