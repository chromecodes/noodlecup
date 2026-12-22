import type { ReactNode } from "react";
import { TTS_POSITIONS, TTS_SPEEDS, TTS_UI_MODES, type TtsPrefs, type TtsPosition, type TtsUiMode } from "../lib/ttsPlayer.js";
import { cn } from "../lib/cn.js";
import { Card } from "./ui/card.js";
import { Select } from "./ui/input.js";

export interface TtsSettingsSectionProps {
  prefs: TtsPrefs;
  /** Browser voices for voice selection (empty list → system default only). */
  voices?: SpeechSynthesisVoice[];
  /** Called with a partial patch on every settings change (caller persists it). */
  onChange: (patch: Partial<TtsPrefs>) => void;
  /** Optional card heading (e.g. "Text-to-Speech" on the providers settings page). */
  title?: string;
  className?: string;
}

const POSITION_LABELS: Record<TtsPosition, string> = {
  "bottom-center": "Bottom center",
  "bottom-right": "Bottom right",
  "bottom-left": "Bottom left",
  "top-right": "Top right",
};

const UI_MODE_LABELS: Record<TtsUiMode, string> = {
  classic: "Classic",
  compact: "Compact",
};

function formatRate(rate: number): string {
  return `${rate}x`;
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        checked ? "border-[var(--primary)] bg-[var(--primary)]" : "border-[var(--border)] bg-[var(--surface-recessed)]",
      )}
    >
      <span
        className={cn(
          "inline-block h-3.5 w-3.5 rounded-full bg-[var(--popover)] shadow-sm transition",
          checked ? "translate-x-[18px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}

function Row({ label, hint, control }: { label: string; hint?: string; control: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <div className="text-xs font-medium text-[var(--foreground)]">{label}</div>
        {hint ? <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">{hint}</div> : null}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/**
 * Reusable, prop-driven panel with all five TTS settings (auto-start, voice,
 * default speed, screen position, player UI mode). Rendered both in the
 * floating player's Settings gear popover and on the providers settings page.
 */
export function TtsSettingsSection({ prefs, voices = [], onChange, title, className }: TtsSettingsSectionProps) {
  const voiceUnavailable = prefs.voiceUri !== null && !voices.some((v) => v.voiceURI === prefs.voiceUri);
  const rateNotInLadder = !TTS_SPEEDS.some((s) => s === prefs.defaultRate);
  return (
    <Card className={cn("px-4 py-2", className)}>
      {title ? (
        <div className="border-b border-[var(--border-hairline)] py-2 text-sm font-semibold tracking-tight text-[var(--foreground)]">
          {title}
        </div>
      ) : null}
      <div className="divide-y divide-[var(--border-hairline)]">
        <Row
          label="Auto-start"
          hint="Read newly completed assistant replies aloud"
          control={<Toggle checked={prefs.autoStart} onChange={(next) => onChange({ autoStart: next })} label="Auto-start reading" />}
        />
        <Row
          label="Voice"
          hint={voices.length === 0 ? "No browser voices detected — using system default" : undefined}
          control={
            <Select
              aria-label="Voice"
              title="Voice used by the floating player"
              className="max-w-[180px]"
              value={prefs.voiceUri ?? ""}
              onChange={(e) => onChange({ voiceUri: e.target.value || null })}
            >
              <option value="">System default</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} · {v.lang}
                </option>
              ))}
              {voiceUnavailable && prefs.voiceUri ? <option value={prefs.voiceUri}>Unavailable voice</option> : null}
            </Select>
          }
        />
        <Row
          label="Default playback speed"
          control={
            <Select
              aria-label="Default playback speed"
              title="Playback speed for new readings"
              value={String(prefs.defaultRate)}
              onChange={(e) => onChange({ defaultRate: Number(e.target.value) })}
            >
              {TTS_SPEEDS.map((s) => (
                <option key={s} value={String(s)}>
                  {formatRate(s)}
                </option>
              ))}
              {rateNotInLadder ? <option value={String(prefs.defaultRate)}>{formatRate(prefs.defaultRate)}</option> : null}
            </Select>
          }
        />
        <Row
          label="Position on screen"
          control={
            <Select
              aria-label="Position on screen"
              title="Where the floating player sits"
              value={prefs.position}
              onChange={(e) => onChange({ position: e.target.value as TtsPosition })}
            >
              {TTS_POSITIONS.map((p) => (
                <option key={p} value={p}>
                  {POSITION_LABELS[p]}
                </option>
              ))}
            </Select>
          }
        />
        <Row
          label="Player UI mode"
          control={
            <Select
              aria-label="Player UI mode"
              title="Classic shows title, timer and settings; compact is minimal"
              value={prefs.uiMode}
              onChange={(e) => onChange({ uiMode: e.target.value as TtsUiMode })}
            >
              {TTS_UI_MODES.map((m) => (
                <option key={m} value={m}>
                  {UI_MODE_LABELS[m]}
                </option>
              ))}
            </Select>
          }
        />
      </div>
    </Card>
  );
}