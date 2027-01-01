import { Loader2, Pause, Play, RotateCcw, RotateCw, Settings2, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { TTS_SPEEDS, formatPlayerTime, type TtsPosition } from "../lib/ttsPlayer.js";
import type { SpeechSynthesisState } from "../state/useSpeechSynthesis.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { TtsSettingsSection } from "./TtsSettingsSection.js";

const POSITION_CLASSES: Record<TtsPosition, string> = {
  "bottom-center": "bottom-4 left-1/2 -translate-x-1/2",
  "bottom-right": "bottom-4 right-4",
  "bottom-left": "bottom-4 left-4",
  "top-right": "top-4 right-4",
};

/**
 * Viewport clamp for the floating bar: on narrow (<640px) screens the bar is
 * pinned to `100vw - 2rem` (matching the 16px position gutters) so no control
 * ever escapes the viewport; `sm:`+ restores content-sized width. Shared by
 * the player and the error alert so all 4 positions stay clamped.
 */
const VIEWPORT_CLAMP = "w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] sm:w-auto sm:max-w-none";

const iconBtn =
  "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

const divider = "h-4 w-px shrink-0 bg-[var(--border-hairline)]";

/**
 * Fixed floating TTS pill (classic or compact UI) driven entirely by the
 * speech hook state: pause/play, thread title, ±15s seeking, live timer,
 * playback speed, a settings gear popover (reusing TtsSettingsSection) and
 * close — positioned per `prefs.position`.
 */
export function TtsPlayer({ speech }: { speech: SpeechSynthesisState }) {
  if (speech.activeKey === null && !speech.error) return null;
  const { prefs } = speech;
  const compact = prefs.uiMode === "compact";
  const paused = speech.paused;
  const nextSpeed = TTS_SPEEDS.find((s) => s > speech.rate) ?? TTS_SPEEDS[0];
  const title = speech.title ?? "Current thread";

  if (speech.activeKey === null && speech.error) {
    return (
      <div
        role="alert"
        aria-label="Text-to-speech error"
        className={cn(
          "fixed z-40 flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--popover)] px-3 py-1.5 text-xs text-[var(--destructive-text)] shadow-xl",
          VIEWPORT_CLAMP,
          POSITION_CLASSES[prefs.position] ?? POSITION_CLASSES["bottom-center"],
        )}
      >
        <span className="min-w-0 max-w-[280px] truncate" title={speech.error}>
          {speech.error}
        </span>
        <button type="button" className={iconBtn} aria-label="Dismiss error" title="Dismiss error" onClick={speech.stop}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Text-to-speech player"
      className={cn(
        "fixed z-40 flex items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--popover)] px-2 py-1.5 shadow-xl sm:gap-1.5 sm:px-2.5",
        VIEWPORT_CLAMP,
        POSITION_CLASSES[prefs.position] ?? POSITION_CLASSES["bottom-center"],
      )}
    >
      <Button
        variant="default"
        size="icon-sm"
        aria-label={speech.synthesizing ? "Synthesizing audio" : paused ? "Play" : "Pause"}
        title={speech.synthesizing ? "Synthesizing audio" : paused ? "Play" : "Pause"}
        onClick={speech.togglePause}
      >
        {speech.synthesizing ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : paused ? (
          <Play className="h-3.5 w-3.5" />
        ) : (
          <Pause className="h-3.5 w-3.5" />
        )}
      </Button>

      {!compact ? (
        <>
          <span className="min-w-0 max-w-[160px] truncate text-xs font-medium text-[var(--foreground)]" title={title}>
            {title}
          </span>
          <span className={divider} />
        </>
      ) : null}

      <button
        type="button"
        className={iconBtn}
        aria-label="Back 15 seconds"
        title="Back 15 seconds"
        onClick={() => speech.seekBy(-15)}
      >
        <RotateCcw className="h-3.5 w-3.5" />
      </button>

      {!compact ? (
        <>
          {/* Narrow screens keep only the elapsed time so every control fits
              inside the 360px viewport clamp; the total returns at `sm:`+. */}
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
            {formatPlayerTime(speech.elapsedSec)}
            <span className="hidden sm:inline"> / ~{formatPlayerTime(speech.durationSec)}</span>
          </span>
          <span className={divider} />
        </>
      ) : null}

      <button
        type="button"
        className={iconBtn}
        aria-label="Forward 15 seconds"
        title="Forward 15 seconds"
        onClick={() => speech.seekBy(15)}
      >
        <RotateCw className="h-3.5 w-3.5" />
      </button>

      {compact ? (
        <>
          <span className={divider} />
          <button type="button" className={iconBtn} aria-label="Close player" title="Close player" onClick={speech.stop}>
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      ) : (
        <>
          <span className={divider} />
          <button
            type="button"
            className={cn(iconBtn, "w-auto min-w-[40px] px-1.5 font-mono text-[11px] font-medium")}
            aria-label={`Playback speed ${speech.rate}x — click to change`}
            title={`Playback speed: ${speech.rate}x (click to change)`}
            onClick={() => speech.setRate(nextSpeed)}
          >
            {speech.rate}x
          </button>
          <Popover>
            <PopoverTrigger
              aria-label="Text-to-speech settings"
              title="Text-to-speech settings"
              className={iconBtn}
            >
              <Settings2 className="h-3.5 w-3.5" />
            </PopoverTrigger>
            <PopoverContent side="top" align="end" sideOffset={10} className="w-[310px] max-w-[calc(100vw-1rem)]">
              <TtsSettingsSection
                prefs={speech.prefs}
                voices={speech.voices}
                kokoroStatus={speech.kokoroStatus}
                kokoroBusy={speech.kokoroBusy}
                onRefreshKokoro={() => void speech.refreshKokoro()}
                onStartKokoro={() => void speech.startKokoro()}
                onStopKokoro={() => void speech.stopKokoro()}
                onChange={speech.updatePrefs}
              />
            </PopoverContent>
          </Popover>
          <span className={divider} />
          <button type="button" className={iconBtn} aria-label="Close player" title="Close player" onClick={speech.stop}>
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      )}
    </div>
  );
}