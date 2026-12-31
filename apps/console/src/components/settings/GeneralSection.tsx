import { useState } from "react";
import { Lock } from "lucide-react";
import { readRailPrefs, setStartupModule, writeRailPrefs } from "../../lib/railPrefs.js";
import { useKokoroTtsStatus, useSpeechVoices, useTtsPrefs } from "../../state/useSpeechSynthesis.js";
import { TtsSettingsSection } from "../TtsSettingsSection.js";
import { SettingsField, SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { FontSettingsSection } from "./FontSettingsSection.js";

/** Startup module choices — rail module ids plus the “last active” rule. */
const STARTUP_OPTIONS = [
  { value: "home", label: "Home" },
  { value: "chat", label: "Chat" },
  { value: "dashboard", label: "Dashboard" },
  { value: "last", label: "Last active" },
] as const;

/**
 * General settings: the startup module selector (persisted through the
 * shared `readRailPrefs` / `writeRailPrefs` seam), the reusable
 * `<TtsSettingsSection />` panel (no duplicated TTS controls), and a
 * read-only, honest readout of the server SecretStore backend — all laid
 * out with the shared Settings primitives.
 */
export function GeneralSection({ secretBackend }: { secretBackend: string }) {
  const [railPrefs, setRailPrefsState] = useState(() => readRailPrefs());
  const [ttsPrefs, updateTtsPrefs] = useTtsPrefs();
  const voices = useSpeechVoices();
  const kokoro = useKokoroTtsStatus();

  const changeStartupModule = (value: string) => {
    const next = setStartupModule(railPrefs, value);
    setRailPrefsState(next);
    writeRailPrefs(next);
  };

  return (
    <div className="space-y-6">
      <SettingsGroup title="Startup" description="Which module opens when Noodlecup loads.">
        <SettingsRow
          title="Startup module"
          description="“Last active” reopens the module you used before leaving."
          meta={<span className="text-[11px] text-[var(--subtle-foreground)]">Applies the next time Noodlecup loads.</span>}
          actions={
            <SettingsField label="" className="w-56">
              <Select
                value={railPrefs.startupModule}
                onValueChange={(value) => changeStartupModule(value || "last")}
                items={toSelectItems(STARTUP_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Startup module" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STARTUP_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsField>
          }
        />
      </SettingsGroup>

      <TtsSettingsSection
        title="Text-to-Speech"
        prefs={ttsPrefs}
        voices={voices}
        kokoroStatus={kokoro.status}
        kokoroBusy={kokoro.busy}
        onRefreshKokoro={() => void kokoro.refresh()}
        onStartKokoro={() => void kokoro.start()}
        onStopKokoro={() => void kokoro.stop()}
        onChange={updateTtsPrefs}
      />

      <FontSettingsSection />

      <SettingsGroup title="Security">
        <SettingsRow
          title="Secret storage backend"
          description="API keys are stored only in the server SecretStore — never in SQLite or logs. Each profile is an isolated instance."
          actions={
            <span className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
              <Lock className="mr-1.5 h-3 w-3 text-[var(--subtle-foreground)]" aria-hidden="true" />
              {secretBackend || "not reported"}
            </span>
          }
        />
      </SettingsGroup>
    </div>
  );
}
