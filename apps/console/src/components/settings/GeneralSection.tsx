import { useState } from "react";
import { Lock } from "lucide-react";
import { readRailPrefs, setStartupModule, writeRailPrefs } from "../../lib/railPrefs.js";
import { useSpeechVoices, useTtsPrefs } from "../../state/useSpeechSynthesis.js";
import { TtsSettingsSection } from "../TtsSettingsSection.js";
import { Card } from "../ui/card.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { FontSettingsSection } from "./FontSettingsSection.js";
import { SessionImportCard } from "./SessionImportCard.js";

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
 * read-only, honest readout of the server SecretStore backend.
 */
export function GeneralSection({ secretBackend, onDataChanged }: { secretBackend: string; onDataChanged?: () => void | Promise<void> }) {
  const [railPrefs, setRailPrefsState] = useState(() => readRailPrefs());
  const [ttsPrefs, updateTtsPrefs] = useTtsPrefs();
  const voices = useSpeechVoices();

  const changeStartupModule = (value: string) => {
    const next = setStartupModule(railPrefs, value);
    setRailPrefsState(next);
    writeRailPrefs(next);
  };

  return (
    <div className="space-y-6">
      <Card className="p-4">
        <div className="text-sm font-medium text-[var(--foreground)]">Startup module</div>
        <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
          Which module opens when Noodlecup loads. “Last active” reopens the module you used before leaving.
        </p>
        <div className="mt-3">
          <Select
            value={railPrefs.startupModule}
            onValueChange={(value) => changeStartupModule(value || "last")}
            items={toSelectItems(STARTUP_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
          >
            <SelectTrigger aria-label="Startup module" className="max-w-[220px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STARTUP_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="mt-2 text-[11px] text-[var(--subtle-foreground)]">Applies the next time Noodlecup loads.</p>
      </Card>

      <TtsSettingsSection
        title="Text-to-Speech"
        prefs={ttsPrefs}
        voices={voices}
        onChange={updateTtsPrefs}
      />

      <FontSettingsSection />

      <SessionImportCard onDataChanged={onDataChanged} />

      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[var(--foreground)]">Secret storage backend</div>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              API keys are stored only in the server SecretStore — never in SQLite or logs. Each profile is an isolated instance.
            </p>
            <div className="mt-2.5 inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
              {secretBackend || "not reported"}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
