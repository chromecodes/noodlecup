import { BarChart3, GitFork, Square, Volume2 } from "lucide-react";
import { CopyButton } from "./CopyButton.js";
import { cn } from "../lib/cn.js";

export interface MessageActionBarProps {
  /** Raw markdown of the assistant message (copied / spoken). */
  text: string;
  messageKey: string;
  upToSeq?: number;
  /** TTS state owned by the parent (useSpeechSynthesis). */
  speechSupported?: boolean;
  isSpeaking?: boolean;
  onSpeakToggle?: (key: string, text: string) => void;
  onFork?: (upToSeq: number) => void;
  onAnalyze?: () => void;
  className?: string;
}

const iconBtn = "inline-flex cursor-pointer items-center justify-center rounded-md border border-[var(--border-hairline)] p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40";

/** Quiet hover action row below a completed assistant message: Copy · Speak · Fork · Analyze. */
export function MessageActionBar({ text, messageKey, upToSeq, speechSupported = false, isSpeaking = false, onSpeakToggle, onFork, onAnalyze, className }: MessageActionBarProps) {
  return (
    <div className={cn("mt-1.5 flex items-center gap-1.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100", isSpeaking && "opacity-100", className)}>
      <CopyButton text={text} label="Copy message" />
      {onSpeakToggle ? (
        <button
          type="button"
          title={speechSupported ? (isSpeaking ? "Stop reading" : "Read aloud") : "Text-to-speech is not supported in this browser"}
          aria-label={isSpeaking ? "Stop reading" : "Read aloud"}
          disabled={!speechSupported}
          className={cn(iconBtn, isSpeaking && "text-[var(--foreground)]")}
          onClick={() => onSpeakToggle(messageKey, text)}
        >
          {isSpeaking ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
        </button>
      ) : null}
      {onFork && upToSeq !== undefined ? (
        <button type="button" title="Fork from here" aria-label="Fork from here" className={iconBtn} onClick={() => onFork(upToSeq)}>
          <GitFork className="h-3.5 w-3.5" />
        </button>
      ) : null}
      {onAnalyze ? (
        <button type="button" title="Analyze loop" aria-label="Analyze loop" className={iconBtn} onClick={onAnalyze}>
          <BarChart3 className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}
