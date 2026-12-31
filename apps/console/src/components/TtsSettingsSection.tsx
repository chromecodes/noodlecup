import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type { TtsEngineStatus } from "../api.js";
import {
  TTS_ENGINES,
  TTS_POSITIONS,
  TTS_SPEEDS,
  TTS_UI_MODES,
  type TtsEngine,
  type TtsPrefs,
  type TtsPosition,
  type TtsUiMode,
} from "../lib/ttsPlayer.js";
import { cn } from "../lib/cn.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Card } from "./ui/card.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "./ui/select.js";
import { Switch } from "./ui/switch.js";

export interface TtsSettingsSectionProps {
  prefs: TtsPrefs;
  /** Browser voices for fallback voice selection (empty list → system default only). */
  voices?: SpeechSynthesisVoice[];
  /** Live local Kokoro daemon status from `/api/tts/status`. */
  kokoroStatus?: TtsEngineStatus | null;
  /** True while a Kokoro daemon start/stop call is in flight. */
  kokoroBusy?: boolean;
  onRefreshKokoro?: () => void;
  onStartKokoro?: () => void;
  onStopKokoro?: () => void;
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

const ENGINE_LABELS: Record<TtsEngine, string> = {
  auto: "Auto (Kokoro → Browser)",
  kokoro: "Kokoro (Local)",
  browser: "Browser Speech",
};

function formatRate(rate: number): string {
  return `${rate}x`;
}

function kokoroBadgeProps(status: TtsEngineStatus | null | undefined): {
  label: string;
  variant: "success" | "warning" | "muted" | "outline";
} {
  if (!status) return { label: "Checking", variant: "muted" };
  if (status.ready) return { label: "Ready", variant: "success" };
  if (status.starting) return { label: "Starting", variant: "warning" };
  if (status.installed) return { label: "Offline", variant: "outline" };
  return { label: "Not installed", variant: "muted" };
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return <Switch checked={checked} onCheckedChange={onChange} ariaLabel={label} title={label} />;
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
 * Reusable, prop-driven panel with all TTS settings (engine, local Kokoro
 * status/voice/daemon controls, auto-start, browser voice, default speed,
 * screen position, player UI mode). Shared between the floating player popover
 * and Settings → General.
 */
export function TtsSettingsSection({
  prefs,
  voices = [],
  kokoroStatus,
  kokoroBusy = false,
  onRefreshKokoro,
  onStartKokoro,
  onStopKokoro,
  onChange,
  title,
  className,
}: TtsSettingsSectionProps) {
  const kokoroVoices = kokoroStatus?.voices ?? [];
  const kokoroVoiceUnavailable =
    prefs.kokoroVoice !== null &&
    kokoroVoices.length > 0 &&
    !kokoroVoices.includes(prefs.kokoroVoice);
  const voiceUnavailable = prefs.voiceUri !== null && !voices.some((v) => v.voiceURI === prefs.voiceUri);
  const rateNotInLadder = !TTS_SPEEDS.some((s) => s === prefs.defaultRate);
  const badge = kokoroBadgeProps(kokoroStatus);
  const canStart = Boolean(kokoroStatus?.installed && !kokoroStatus.ready && !kokoroStatus.starting && onStartKokoro);
  const canStop = Boolean(kokoroStatus?.managed && (kokoroStatus.ready || kokoroStatus.starting) && onStopKokoro);

  return (
    <Card className={cn("px-4 py-2", className)}>
      {title ? (
        <div className="border-b border-[var(--border-hairline)] py-2 text-sm font-semibold tracking-tight text-[var(--foreground)]">
          {title}
        </div>
      ) : null}
      <div className="divide-y divide-[var(--border-hairline)]">
        <Row
          label="Engine"
          hint={
            prefs.engine === "kokoro" && !kokoroStatus?.ready
              ? "Kokoro daemon is not ready"
              : prefs.engine === "browser" && voices.length === 0
                ? "No browser voices detected on this system"
                : undefined
          }
          control={
            <Select
              value={prefs.engine}
              onValueChange={(value) => onChange({ engine: value as TtsEngine })}
              items={toSelectItems(TTS_ENGINES.map((e) => ({ value: e, label: ENGINE_LABELS[e] })))}
            >
              <SelectTrigger aria-label="TTS engine" title="Speech synthesis engine" className="max-w-[190px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_ENGINES.map((e) => (
                  <SelectItem key={e} value={e}>
                    {ENGINE_LABELS[e]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />

        <Row
          label="Local Kokoro"
          hint={kokoroStatus?.error ?? (kokoroStatus?.managed ? "Managed by Noodlecup" : undefined)}
          control={
            <div className="flex items-center gap-1.5">
              <Badge variant={badge.variant}>{badge.label}</Badge>
              {canStart ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={kokoroBusy}
                  onClick={onStartKokoro}
                >
                  {kokoroBusy ? "Starting…" : "Start"}
                </Button>
              ) : null}
              {canStop ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={kokoroBusy}
                  onClick={onStopKokoro}
                >
                  {kokoroBusy ? "Stopping…" : "Stop"}
                </Button>
              ) : null}
              {onRefreshKokoro ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh Kokoro status"
                  title="Refresh Kokoro status"
                  onClick={onRefreshKokoro}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          }
        />

        {kokoroStatus?.ready && kokoroVoices.length > 0 ? (
          <Row
            label="Kokoro voice"
            hint={kokoroStatus.defaultVoice ? `Default: ${kokoroStatus.defaultVoice}` : undefined}
            control={
              <Select
                value={prefs.kokoroVoice ?? ""}
                onValueChange={(value) => onChange({ kokoroVoice: value || null })}
                items={toSelectItems([
                  { value: "", label: "Daemon default" },
                  ...kokoroVoices.map((v) => ({ value: v, label: v })),
                  ...(kokoroVoiceUnavailable && prefs.kokoroVoice
                    ? [{ value: prefs.kokoroVoice, label: `${prefs.kokoroVoice} (unavailable)` }]
                    : []),
                ])}
              >
                <SelectTrigger aria-label="Kokoro voice" title="Voice served by local Kokoro daemon" className="max-w-[180px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Daemon default</SelectItem>
                  {kokoroVoices.map((v) => (
                    <SelectItem key={v} value={v}>
                      {v}
                    </SelectItem>
                  ))}
                  {kokoroVoiceUnavailable && prefs.kokoroVoice ? (
                    <SelectItem value={prefs.kokoroVoice}>{prefs.kokoroVoice} (unavailable)</SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            }
          />
        ) : null}

        <Row
          label="Auto-start"
          hint="Read newly completed assistant replies aloud"
          control={<Toggle checked={prefs.autoStart} onChange={(next) => onChange({ autoStart: next })} label="Auto-start reading" />}
        />

        <Row
          label="Browser voice"
          hint={voices.length === 0 ? "No browser voices detected — using system default" : undefined}
          control={
            <Select
              value={prefs.voiceUri ?? ""}
              onValueChange={(value) => onChange({ voiceUri: value || null })}
              items={toSelectItems([
                { value: "", label: "System default" },
                ...voices.map((v) => ({ value: v.voiceURI, label: `${v.name} · ${v.lang}` })),
                ...(voiceUnavailable && prefs.voiceUri ? [{ value: prefs.voiceUri, label: "Unavailable voice" }] : []),
              ])}
            >
              <SelectTrigger aria-label="Browser voice" title="Browser voice used for fallback speech" className="max-w-[180px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {voices.map((v) => (
                  <SelectItem key={v.voiceURI} value={v.voiceURI}>
                    {v.name} · {v.lang}
                  </SelectItem>
                ))}
                {voiceUnavailable && prefs.voiceUri ? (
                  <SelectItem value={prefs.voiceUri}>Unavailable voice</SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          }
        />

        <Row
          label="Default playback speed"
          control={
            <Select
              value={String(prefs.defaultRate)}
              onValueChange={(value) => onChange({ defaultRate: Number(value) })}
              items={toSelectItems([
                ...TTS_SPEEDS.map((s) => ({ value: String(s), label: formatRate(s) })),
                ...(rateNotInLadder ? [{ value: String(prefs.defaultRate), label: formatRate(prefs.defaultRate) }] : []),
              ])}
            >
              <SelectTrigger aria-label="Default playback speed" title="Playback speed for new readings">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_SPEEDS.map((s) => (
                  <SelectItem key={s} value={String(s)}>
                    {formatRate(s)}
                  </SelectItem>
                ))}
                {rateNotInLadder ? (
                  <SelectItem value={String(prefs.defaultRate)}>{formatRate(prefs.defaultRate)}</SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          }
        />

        <Row
          label="Position on screen"
          control={
            <Select
              value={prefs.position}
              onValueChange={(value) => onChange({ position: value as TtsPosition })}
              items={toSelectItems(TTS_POSITIONS.map((p) => ({ value: p, label: POSITION_LABELS[p] })))}
            >
              <SelectTrigger aria-label="Position on screen" title="Where the floating player sits">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_POSITIONS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {POSITION_LABELS[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />

        <Row
          label="Player UI mode"
          control={
            <Select
              value={prefs.uiMode}
              onValueChange={(value) => onChange({ uiMode: value as TtsUiMode })}
              items={toSelectItems(TTS_UI_MODES.map((m) => ({ value: m, label: UI_MODE_LABELS[m] })))}
            >
              <SelectTrigger aria-label="Player UI mode" title="Classic shows title, timer and settings; compact is minimal">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_UI_MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {UI_MODE_LABELS[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </div>
    </Card>
  );
}
