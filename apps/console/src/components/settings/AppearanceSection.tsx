import { useState } from "react";
import { Check, Moon, Sun } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { readRailPrefs, setShowBadges, writeRailPrefs } from "../../lib/railPrefs.js";
import type { ThemeMode } from "../../lib/prefs.js";
import { Card } from "../ui/card.js";

/**
 * Three-tone surface preview scoped to the *target* theme via the `.dark` /
 * `.light` token classes from `theme.css`: workspace tone, raised surface,
 * and hairline border — the same hierarchy in both themes.
 */
function SurfacePreview({ mode }: { mode: ThemeMode }) {
  return (
    <div
      aria-hidden="true"
      className={cn("flex h-full w-full flex-col gap-1 rounded-md border border-[var(--border)] p-1.5", mode === "dark" ? "dark" : "light")}
    >
      <div className="flex-1 rounded-sm bg-[var(--canvas)]" />
      <div className="flex-1 rounded-sm bg-[var(--surface-raised)]" />
      <div className="h-1.5 rounded-sm border border-[var(--border-hairline)] bg-[var(--canvas)]" />
    </div>
  );
}

function ThemeCard({
  mode,
  label,
  hint,
  active,
  onSelect,
}: {
  mode: ThemeMode;
  label: string;
  hint: string;
  active: boolean;
  onSelect: () => void;
}) {
  const Icon = mode === "dark" ? Moon : Sun;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "cursor-pointer rounded-[var(--radius)] border p-3 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        active
          ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]"
          : "border-[var(--border-hairline)] bg-[var(--surface-raised)] hover:bg-[var(--state-hover)]",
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

/** Small switch used for the rail badges preference. */
function BadgeToggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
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

/**
 * Appearance: Dark / Light theme selector cards wired to the app-level
 * `theme` / `onToggleTheme` pair, the activity rail badges toggle
 * (`showBadges`, persisted through `readRailPrefs` / `writeRailPrefs`), and
 * a quiet note describing the strict 3-tone zinc surface hierarchy.
 */
export function AppearanceSection({ theme, onToggleTheme }: { theme: ThemeMode; onToggleTheme: () => void }) {
  const [railPrefs, setRailPrefsState] = useState(() => readRailPrefs());

  const changeBadges = (next: boolean) => {
    const updated = setShowBadges(railPrefs, next);
    setRailPrefsState(updated);
    writeRailPrefs(updated);
  };

  return (
    <div className="space-y-6">
      <Card className="p-4">
        <div className="text-sm font-medium text-[var(--foreground)]">Theme</div>
        <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
          Noodlecup ships two strict zinc themes — pick the one that fits your environment.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <ThemeCard
            mode="dark"
            label="Dark"
            hint="Zinc 950 workspace, zinc 900 surfaces, zinc 850 borders, soft white ink."
            active={theme === "dark"}
            onSelect={() => { if (theme !== "dark") onToggleTheme(); }}
          />
          <ThemeCard
            mode="light"
            label="Light"
            hint="The same three-tone hierarchy mirrored: zinc 100 workspace, zinc 50 surfaces, zinc 200 borders."
            active={theme === "light"}
            onSelect={() => { if (theme !== "light") onToggleTheme(); }}
          />
        </div>
      </Card>

      <Card className="p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-[var(--foreground)]">Activity rail badges</div>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Show module status badges on the activity rail.
            </p>
          </div>
          <BadgeToggle checked={railPrefs.showBadges} onChange={changeBadges} label="Show activity rail badges" />
        </div>
      </Card>

      <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
        The interface uses a strict 3-tone zinc surface hierarchy: the darkest tone is the workspace, a
        middle tone carries panels and cards, and the lightest tone is reserved for borders — mirrored
        in light mode. No other colors sneak in.
      </p>
    </div>
  );
}
