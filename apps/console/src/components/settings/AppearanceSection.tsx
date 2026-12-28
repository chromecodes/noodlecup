import { useState } from "react";
import { Check, Contrast, Moon, Sun } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { readRailPrefs, setShowBadges, writeRailPrefs } from "../../lib/railPrefs.js";
import { themeRootClasses, type ThemeMode } from "../../lib/prefs.js";
import { FileTypeIcon, FolderTypeIcon } from "../FileReferenceLink.js";
import { FileIconThemeProvider, useFileIconTheme } from "../FileIconThemeProvider.js";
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
 * Sample rows rendered in a *specific* icon theme (via a fixed preview scope)
 * so each theme card shows the real icons live, exactly as the workspace and
 * File Manager render them.
 */
function IconThemePreview({ themeId }: { themeId: string }) {
  const samples: ReadonlyArray<{ path: string }> = [
    { path: "src/App.tsx" },
    { path: "packages/db/src/schema.ts" },
    { path: "README.md" },
    { path: "package.json" },
  ];
  return (
    <FileIconThemeProvider themeId={themeId}>
      <div
        aria-hidden="true"
        className="flex h-full flex-col justify-center gap-1 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 font-mono text-[10px] text-[var(--muted-foreground)]"
      >
        {samples.map(({ path }) => (
          <span key={path} className="flex min-w-0 items-center gap-1.5">
            <FileTypeIcon path={path} className="h-3 w-3 shrink-0" />
            <span className="min-w-0 truncate">{path}</span>
          </span>
        ))}
        <span className="flex min-w-0 items-center gap-1.5">
          <FolderTypeIcon name="src" expanded className="h-3 w-3 shrink-0" />
          <span className="min-w-0 truncate">src/</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <FolderTypeIcon name="docs" expanded={false} className="h-3 w-3 shrink-0" />
          <span className="min-w-0 truncate">docs/</span>
        </span>
      </div>
    </FileIconThemeProvider>
  );
}

function IconThemeCard({
  themeId,
  label,
  description,
  active,
  onSelect,
}: {
  themeId: string;
  label: string;
  description?: string;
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
        <span className="text-sm font-medium text-[var(--foreground)]">{label}</span>
        {active ? <Check className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" /> : null}
      </div>
      <div className="mt-2.5 h-28">
        <IconThemePreview themeId={themeId} />
      </div>
      {description ? <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">{description}</p> : null}
    </button>
  );
}

/**
 * File icon theme selector, fully data-driven from the registry (builtin +
 * any merged plugin themes). Changing the selection updates every file pill
 * and the File Manager tree live through the app-root provider.
 */
function FileIconThemeSection() {
  const { themes, themeId, setThemeId } = useFileIconTheme();
  return (
    <SettingsGroup
      title="File icon theme"
      description="Icons for files and folders across chat links and the File Manager. Monochrome themes pair well with Minimal Monochrome; the default keeps files effortless to spot."
    >
      <div className="p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {themes.map((theme) => (
            <IconThemeCard
              key={theme.id}
              themeId={theme.id}
              label={theme.label}
              description={theme.description}
              active={themeId === theme.id}
              onSelect={() => setThemeId(theme.id)}
            />
          ))}
        </div>
      </div>
    </SettingsGroup>
  );
}

/**
 * Appearance: the four-theme selector (Dark / Light / Mono Dark / Mono Light)
 * wired to the app-level `theme` plus `onSetTheme` (falling back to the
 * `onToggleTheme` pair when only the toggle seam exists), the activity
 * rail badges toggle persisted through `readRailPrefs` / `writeRailPrefs`,
 * and the data-driven file icon theme selector.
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

      <FileIconThemeSection />

      <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
        The interface keeps a strict 3-tone surface hierarchy: the workspace tone, a raised panel tone,
        and crisp borders — mirrored in light mode and collapsed to pure neutrals in the mono themes.
      </p>
    </div>
  );
}
