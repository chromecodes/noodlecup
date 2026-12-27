import { useState } from "react";
import { Check, Contrast, Moon, Sun } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { readRailPrefs, setShowBadges, writeRailPrefs } from "../../lib/railPrefs.js";
import { themeRootClasses, type ThemeMode } from "../../lib/prefs.js";
import { SettingsGroup } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

/** All four selectable theme modes, in selector order. */
const THEME_CHOICES: ReadonlyArray<{ mode: ThemeMode; label: string; hint: string; icon: typeof Moon }> = [
  {
    mode: "dark",
    label: "Dark",
    hint: "Zinc 950 workspace, zinc 900 surfaces, soft white ink.",
    icon: Moon,
  },
  {
    mode: "light",
    label: "Light",
    hint: "The same three-tone hierarchy mirrored in zinc 100 / zinc 50.",
    icon: Sun,
  },
  {
    mode: "mono-dark",
    label: "Mono Dark",
    hint: "Zero-chroma graphite on deep charcoal — pure ink & paper.",
    icon: Contrast,
  },
  {
    mode: "mono-light",
    label: "Mono Light",
    hint: "Pure neutral paper with crisp graphite ink and edges.",
    icon: Contrast,
  },
];

/**
 * Live surface preview scoped to the *target* theme: the actual `dark` /
 * `light` + `theme-mono` token classes from `theme.css` are applied to the
 * preview root, then a mini canvas / raised card / primary button / secondary
 * button render from those tokens — every card previews the real thing.
 */
function SurfacePreview({ mode }: { mode: ThemeMode }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-full w-full flex-col gap-1.5 rounded-md border border-[var(--border)] p-1.5",
        themeRootClasses(mode).join(" "),
      )}
    >
      <div className="flex-1 rounded-sm bg-[var(--canvas)]" />
      <div className="flex items-center justify-between gap-1.5 rounded-sm border border-[var(--border)] bg-[var(--surface-raised)] px-1.5 py-1">
        <span className="inline-flex h-4 items-center rounded-sm bg-[var(--primary)] px-1.5 text-[8px] font-medium text-[var(--primary-foreground)]">
          Primary
        </span>
        <span className="inline-flex h-4 items-center rounded-sm border border-[var(--border-strong)] bg-[var(--surface-raised)] px-1.5 text-[8px] font-medium text-[var(--foreground)]">
          Secondary
        </span>
      </div>
    </div>
  );
}

function ThemeCard({
  mode,
  label,
  hint,
  icon: Icon,
  active,
  onSelect,
}: {
  mode: ThemeMode;
  label: string;
  hint: string;
  icon: typeof Moon;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "cursor-pointer rounded-[var(--radius)] border p-3 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        active
          ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]"
          : "border-[var(--border)] bg-[var(--surface-raised)] hover:bg-[var(--state-hover)]",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium text-[var(--foreground)]">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
        {active ? <Check className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" /> : null}
      </div>
      <div className="mt-2.5 h-16">
        <SurfacePreview mode={mode} />
      </div>
      <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">{hint}</p>
    </button>
  );
}

/**
 * Appearance: the four-theme selector (Dark / Light / Mono Dark / Mono Light)
 * wired to the app-level `theme` plus `onSetTheme` (falling back to the
 * `onToggleTheme` pair when only the toggle seam exists), and the activity
 * rail badges toggle persisted through `readRailPrefs` / `writeRailPrefs`.
 */
export function AppearanceSection({
  theme,
  onToggleTheme,
  onSetTheme,
}: {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSetTheme?: (mode: ThemeMode) => void;
}) {
  const [railPrefs, setRailPrefsState] = useState(() => readRailPrefs());

  const changeBadges = (next: boolean) => {
    const updated = setShowBadges(railPrefs, next);
    setRailPrefsState(updated);
    writeRailPrefs(updated);
  };

  const selectTheme = (mode: ThemeMode) => {
    if (mode === theme) return;
    if (onSetTheme) onSetTheme(mode);
    else onToggleTheme();
  };

  return (
    <div className="space-y-6">
      <SettingsGroup
        title="Theme"
        description="Two strict zinc themes and two zero-chroma monochromatic themes — the preview renders the real tokens."
      >
        <div className="p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {THEME_CHOICES.map((choice) => (
              <ThemeCard
                key={choice.mode}
                mode={choice.mode}
                label={choice.label}
                hint={choice.hint}
                icon={choice.icon}
                active={theme === choice.mode}
                onSelect={() => selectTheme(choice.mode)}
              />
            ))}
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup title="Activity rail">
        <SettingsSwitchRow
          label="Activity rail badges"
          description="Show module status badges on the activity rail."
          checked={railPrefs.showBadges}
          onChange={changeBadges}
        />
      </SettingsGroup>

      <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
        The interface keeps a strict 3-tone surface hierarchy: the workspace tone, a raised panel tone,
        and crisp borders — mirrored in light mode and collapsed to pure neutrals in the mono themes.
      </p>
    </div>
  );
}
