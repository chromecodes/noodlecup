import { useState } from "react";
import { Check, Contrast, Maximize2, Moon, Palette, SquareTerminal, Sun } from "lucide-react";
import { cn } from "../../lib/cn.js";
import {
  DEFAULT_FOCUS_MODE_PREFS,
  FOCUS_WIDTH_OPTIONS,
  type FocusModePrefs,
} from "../../lib/focusMode.js";
import { readRailPrefs, setShowBadges, writeRailPrefs } from "../../lib/railPrefs.js";
import { themeRootClasses, type ThemeMode } from "../../lib/prefs.js";
import {
  THEME_CATEGORIES,
  THEME_DEFINITIONS,
  type ThemeDefinition,
  type ThemePolarity,
} from "../../lib/themeRegistry.js";
import { FileTypeIcon, FolderTypeIcon } from "../FileReferenceLink.js";
import { FileIconThemeProvider, useFileIconTheme } from "../FileIconThemeProvider.js";
import { Badge } from "../ui/badge.js";
import { SettingsGroup } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

/** Polarity filter for browsing the theme catalog. */
type PolarityFilter = "all" | ThemePolarity;

const POLARITY_FILTERS: ReadonlyArray<{ id: PolarityFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
];

/** Category/polarity → icon mapping; the registry itself stays pure data. */
function themeIcon(theme: ThemeDefinition): typeof Moon {
  if (theme.category === "ide") return SquareTerminal;
  if (theme.category === "coding") return Palette;
  if (theme.themeClass === "theme-mono") return Contrast;
  return theme.polarity === "light" ? Sun : Moon;
}

/**
 * Live surface preview scoped to the *target* theme: the actual polarity +
 * `theme-*` token classes from `theme.css` are applied to the preview root,
 * then a mini canvas, selection hint, raised card, Primary/Secondary pills and
 * the four real semantic accent dots render from those tokens — every card
 * previews the real thing.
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
      <div className="h-3 rounded-sm border border-[var(--surface-selected-border)] bg-[var(--surface-selected)]" />
      <div className="flex items-center justify-between gap-1.5 rounded-sm border border-[var(--border)] bg-[var(--surface-raised)] px-1.5 py-1">
        <span className="inline-flex h-4 items-center rounded-sm bg-[var(--primary)] px-1.5 text-[8px] font-medium text-[var(--primary-foreground)]">
          Primary
        </span>
        <span className="inline-flex h-4 items-center rounded-sm border border-[var(--border-strong)] bg-[var(--surface-raised)] px-1.5 text-[8px] font-medium text-[var(--foreground)]">
          Secondary
        </span>
        <span className="flex items-center gap-1">
          {["--primary", "--success", "--warning", "--destructive"].map((token) => (
            <span
              key={token}
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: `var(${token})` }}
            />
          ))}
        </span>
      </div>
    </div>
  );
}

function ThemeCard({
  theme,
  active,
  onSelect,
}: {
  theme: ThemeDefinition;
  active: boolean;
  onSelect: () => void;
}) {
  const Icon = themeIcon(theme);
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
          {theme.label}
        </span>
        {active ? <Check className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" /> : null}
      </div>
      <div className="mt-2.5 h-16">
        <SurfacePreview mode={theme.id} />
      </div>
      <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">{theme.description}</p>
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

/** Live mini-shell preview showing which columns stay visible in Focus Mode. */
function FocusModePreview({ prefs }: { prefs: FocusModePrefs }) {
  const showRail = !(prefs.enabled && prefs.hideRail);
  const showNav = !(prefs.enabled && prefs.hideNav);
  const showPanel = !(prefs.enabled && prefs.hideSubActions);
  const widthClass =
    prefs.enabled && prefs.maxContentWidth === "reading"
      ? "max-w-[56%]"
      : prefs.enabled && prefs.maxContentWidth === "normal"
        ? "max-w-[78%]"
        : "max-w-full";

  return (
    <div
      aria-hidden="true"
      className="flex h-24 w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--canvas)]"
    >
      {showRail ? (
        <div className="flex w-4 shrink-0 flex-col items-center gap-1 border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] py-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted-foreground)]/60" />
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted-foreground)]/35" />
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted-foreground)]/35" />
        </div>
      ) : null}
      {showNav ? (
        <div className="flex w-16 shrink-0 flex-col gap-1 border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] p-2">
          <span className="h-1.5 w-10 rounded-sm bg-[var(--muted-foreground)]/40" />
          <span className="h-1.5 w-12 rounded-sm bg-[var(--muted-foreground)]/25" />
          <span className="h-1.5 w-8 rounded-sm bg-[var(--muted-foreground)]/25" />
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--background)]">
        <div
          className={cn(
            "flex h-4 items-center gap-1 border-b border-[var(--border-hairline)] px-2 transition-opacity",
            prefs.enabled && prefs.dimChrome ? "opacity-25" : "opacity-100",
          )}
        >
          <span className="h-1.5 w-12 rounded-sm bg-[var(--muted-foreground)]/45" />
        </div>
        <div className="flex flex-1 items-center justify-center p-2">
          <div
            className={cn(
              "flex h-full w-full flex-col justify-center gap-1.5 rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2 transition-all",
              widthClass,
            )}
          >
            <span className="h-1.5 w-2/3 rounded-sm bg-[var(--foreground)]/45" />
            <span className="h-1.5 w-full rounded-sm bg-[var(--muted-foreground)]/30" />
            <span className="h-1.5 w-4/5 rounded-sm bg-[var(--muted-foreground)]/25" />
          </div>
        </div>
      </div>
      {showPanel ? (
        <div className="flex w-14 shrink-0 flex-col gap-1 border-l border-[var(--border-hairline)] bg-[var(--background)] p-2">
          <span className="h-1.5 w-8 rounded-sm bg-[var(--muted-foreground)]/40" />
          <span className="h-8 w-full rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-raised)]" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Appearance: the data-driven theme catalog (core zinc + mono, IDE & AI
 * styles, classic coding palettes) with a polarity filter, Focus Mode controls
 * with live mini-shell preview, activity rail badges toggle, and the
 * data-driven file icon theme selector.
 */
export function AppearanceSection({
  theme,
  onToggleTheme,
  onSetTheme,
  focusMode,
  onChangeFocusMode,
}: {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSetTheme?: (mode: ThemeMode) => void;
  focusMode?: FocusModePrefs;
  onChangeFocusMode?: (next: FocusModePrefs) => void;
}) {
  const [railPrefs, setRailPrefsState] = useState(() => readRailPrefs());
  const [polarityFilter, setPolarityFilter] = useState<PolarityFilter>("all");
  const effectiveFocus = focusMode ?? DEFAULT_FOCUS_MODE_PREFS;
  const updateFocus = (patch: Partial<FocusModePrefs>) => {
    onChangeFocusMode?.({ ...effectiveFocus, ...patch });
  };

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
        description="Core zinc & monochrome themes, IDE & AI styles, and classic coding palettes — every preview renders the real tokens."
        actions={
          <div
            className="inline-flex rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-recessed)] p-0.5"
            role="group"
            aria-label="Filter themes by polarity"
          >
            {POLARITY_FILTERS.map((option) => {
              const active = polarityFilter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPolarityFilter(option.id)}
                  className={cn(
                    "cursor-pointer rounded-[calc(var(--radius)-2px)] px-2.5 py-1 text-xs font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    active
                      ? "bg-[var(--surface-selected)] text-[var(--primary)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        }
      >
        <div className="space-y-5 p-4">
          {THEME_CATEGORIES.map((category) => {
            const themes = THEME_DEFINITIONS.filter(
              (def) =>
                def.category === category.id &&
                (polarityFilter === "all" || def.polarity === polarityFilter),
            );
            if (themes.length === 0) return null;
            return (
              <div key={category.id}>
                <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[var(--subtle-foreground)]">
                  {category.label}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {themes.map((def) => (
                    <ThemeCard
                      key={def.id}
                      theme={def}
                      active={theme === def.id}
                      onSelect={() => selectTheme(def.id)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Focus mode"
        description="Hide surrounding panes, dim the top bar, and center conversation text without losing your saved layout."
        actions={
          <Badge variant="outline" className="font-mono">
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            <span>Ctrl+Shift+Z</span>
          </Badge>
        }
      >
        <div className="border-b border-[var(--border-hairline)] p-4">
          <FocusModePreview prefs={effectiveFocus} />
        </div>
        <SettingsSwitchRow
          label="Enable focus mode"
          description="Apply your chosen distraction-free layout immediately across the workspace."
          checked={effectiveFocus.enabled}
          disabled={!onChangeFocusMode}
          onChange={(enabled) => updateFocus({ enabled })}
        />
        <SettingsSwitchRow
          label="Hide activity rail"
          description="Collapse the left 48px module rail for maximum horizontal space."
          checked={effectiveFocus.hideRail}
          disabled={!onChangeFocusMode}
          onChange={(hideRail) => updateFocus({ hideRail })}
        />
        <SettingsSwitchRow
          label="Hide sidebar nav"
          description="Collapse the thread and module navigation column while focused."
          checked={effectiveFocus.hideNav}
          disabled={!onChangeFocusMode}
          onChange={(hideNav) => updateFocus({ hideNav })}
        />
        <SettingsSwitchRow
          label="Hide right panel"
          description="Collapse the Browser, Files, Git, and Subagents panel while focused."
          checked={effectiveFocus.hideSubActions}
          disabled={!onChangeFocusMode}
          onChange={(hideSubActions) => updateFocus({ hideSubActions })}
        />
        <SettingsSwitchRow
          label="Dim header until hover"
          description="Keep the workspace top bar subtle until you move your pointer over it."
          checked={effectiveFocus.dimChrome}
          disabled={!onChangeFocusMode}
          onChange={(dimChrome) => updateFocus({ dimChrome })}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-[var(--foreground)]">Reading width</div>
            <p className="text-xs text-[var(--muted-foreground)]">
              Width of the conversation timeline inside focus mode.
            </p>
          </div>
          <div
            className="inline-flex rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-recessed)] p-0.5"
            role="group"
            aria-label="Focus mode reading width"
          >
            {FOCUS_WIDTH_OPTIONS.map((option) => {
              const active = effectiveFocus.maxContentWidth === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  disabled={!onChangeFocusMode}
                  title={option.hint}
                  onClick={() => updateFocus({ maxContentWidth: option.id })}
                  className={cn(
                    "cursor-pointer rounded-[calc(var(--radius)-2px)] px-2.5 py-1 text-xs font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50",
                    active
                      ? "bg-[var(--surface-selected)] text-[var(--primary)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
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
        Every theme keeps the strict 3-tone surface hierarchy — workspace tone, raised panel
        tone, crisp borders — with pure OKLCH tokens, vibrant chart palettes, and light/dark
        file icons that follow each theme's polarity automatically.
      </p>
    </div>
  );
}
