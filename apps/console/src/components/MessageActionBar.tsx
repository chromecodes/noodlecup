import type { ReactNode } from "react";
import { BarChart3, GitFork, Square, Volume2 } from "lucide-react";
import { CopyButton } from "./CopyButton.js";
import { Tooltip } from "./ui/tooltip.js";
import { cn } from "../lib/cn.js";

export interface MessageActionBarProps {
  /** Raw markdown of the assistant message (copied / spoken). */
  text: string;
  messageKey: string;
  upToSeq?: number;
  /** Optional inline rating control rendered right after Copy. */
  ratingSlot?: ReactNode;
  /** TTS state owned by the parent (useSpeechSynthesis). */
  speechSupported?: boolean;
  isSpeaking?: boolean;
  onSpeakToggle?: (key: string, text: string) => void;
  onFork?: (upToSeq: number) => void;
  onAnalyze?: () => void;
  className?: string;
}

const iconBtn = "inline-flex cursor-pointer items-center justify-center rounded-md border border-[var(--border-hairline)] p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

/** Quiet hover action row below a completed assistant message: Copy · Rating · Text-to-Speech · Fork · Loop Analyse. */
export function MessageActionBar({ text, messageKey, upToSeq, ratingSlot, speechSupported = false, isSpeaking = false, onSpeakToggle, onFork, onAnalyze, className }: MessageActionBarProps) {
  const speakLabel = speechSupported
    ? isSpeaking
      ? "Stop reading"
      : "Text-to-speech"
    : "Text-to-speech is not supported in this browser";

  return (
    <div
      className={cn(
        // Touch screens never hover: keep Copy · Rating · TTS · Fork · Loop
        // Analyse always visible below `sm:` and on `hover:none` devices;
        // desktop keeps the quiet hover/focus reveal.
        "mt-1.5 flex flex-wrap items-center gap-1.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        // While speaking the Stop control must stay visible everywhere —
        // override both the base and the `sm:` hover-hide.
        isSpeaking && "opacity-100 sm:opacity-100",
        className,
      )}
    >
      <Tooltip content="Copy message">
        <CopyButton text={text} label="Copy message" />
      </Tooltip>
      {ratingSlot ? (
        <Tooltip content="Rate response">
          <div className="inline-flex items-start">{ratingSlot}</div>
        </Tooltip>
      ) : null}
      {onSpeakToggle ? (
        <Tooltip content={speakLabel}>
          <button
            type="button"
            aria-label={isSpeaking ? "Stop reading" : "Read aloud"}
            disabled={!speechSupported}
            className={cn(iconBtn, isSpeaking && "text-[var(--foreground)]")}
            onClick={() => onSpeakToggle(messageKey, text)}
          >
            {isSpeaking ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        </Tooltip>
      ) : null}
      {onFork && upToSeq !== undefined ? (
        <Tooltip content="Fork from here">
          <button type="button" aria-label="Fork from here" className={iconBtn} onClick={() => onFork(upToSeq)}>
            <GitFork className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      ) : null}
      {onAnalyze ? (
        <Tooltip content="Loop analyse">
          <button type="button" aria-label="Analyze loop" className={iconBtn} onClick={onAnalyze}>
            <BarChart3 className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}
