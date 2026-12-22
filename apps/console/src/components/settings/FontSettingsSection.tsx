import { useState } from "react";
import { Check, ChevronDown, Minus, Plus, RotateCcw } from "lucide-react";
import { Select } from "@base-ui/react/select";
import {
  FONT_FAMILY_PRESETS,
  FONT_SIZE_LIMITS,
  clampFontSize,
  normalizeColorOverride,
  presetById,
  resolveFontFamilyCss,
  sanitizeFontFamily,
  type FontScope,
  type FontScopePrefs,
} from "../../lib/fontPrefs.js";
import { useFontPrefs } from "../../state/useFontPrefs.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";

/**
 * Font management (blueprint §3): separate family / size / color controls for
 * **App Components** (chrome) and **Workbench Components** (chat prose), each
 * with a live preview and per-scope reset, plus a global reset. Uses
 * `@base-ui/react/select` directly (never the legacy native `<Select>` from
 * `ui/input.js`) and styles strictly with the 3-tone zinc tokens — zero
 * hardcoded hex colors; hex values only ever appear as runtime-resolved,
 * user-chosen color input values.
 */

/** Ink-tier swatches rendered with theme vars; resolved to hex on click. */
const INK_SWATCH_VARS = ["--ink", "--muted-foreground", "--subtle-foreground", "--readback-foreground"] as const;

/**
 * Resolve any CSS color (oklch, rgb, named…) to `#rrggbb` through a 1×1
 * canvas probe. Returns null outside a browser or when the color is not
 * accepted (invalid assignments leave `fillStyle` untouched, detected via
 * the sentinel).
 */
function cssColorToHex(color: string): string | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "rgb(254, 253, 252)";
    ctx.fillStyle = color;
    if (ctx.fillStyle === "rgb(254, 253, 252)") return null;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const hex = (n: number | undefined) => (n ?? 0).toString(16).padStart(2, "0");
    return `#${hex(data[0])}${hex(data[1])}${hex(data[2])}`;
  } catch {
    return null;
  }
}

/** Resolve a theme CSS var (e.g. `--ink`) on <html> to a hex color. */
function resolveThemeVarToHex(varName: string): string | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return raw.length > 0 ? cssColorToHex(raw) : null;
  } catch {
    return null;
  }
}

/** Base UI family dropdown (prop-driven; used by both scope panels). */
function FamilySelect({ value, onChange, label }: { value: string; onChange: (next: string) => void; label: string }) {
  return (
    <Select.Root
      value={value}
      onValueChange={(next) => onChange(typeof next === "string" && next.length > 0 ? next : "system")}
    >
      <Select.Trigger
        aria-label={label}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-xs text-[var(--foreground)] outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[popup-open]:border-[var(--ring)]"
      >
        <Select.Value>{(selected: unknown) => presetById(String(selected))?.label ?? "System"}</Select.Value>
        <Select.Icon className="text-[var(--muted-foreground)]">
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={6} align="start" className="z-50">
          <Select.Popup className="max-h-64 w-[var(--anchor-width)] min-w-[180px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1 text-[var(--foreground)] shadow-xl outline-none">
            <Select.List>
              {FONT_FAMILY_PRESETS.map((preset) => (
                <Select.Item
                  key={preset.id}
                  value={preset.id}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--state-hover)]"
                >
                  <Select.ItemText>{preset.label}</Select.ItemText>
                  <Select.ItemIndicator>
                    <Check className="h-3.5 w-3.5 text-[var(--primary)]" aria-hidden="true" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

/** Size slider + step buttons + px readout (bounds come from FONT_SIZE_LIMITS). */
function SizeControl({
  scope,
  value,
  onChange,
}: {
  scope: FontScope;
  value: number;
  onChange: (px: number) => void;
}) {
  const limits = FONT_SIZE_LIMITS[scope];
  return (
    <div className="flex items-center gap-2">
      <Button
        size="icon-sm"
        variant="outline"
        aria-label="Decrease font size"
        disabled={value <= limits.min}
        onClick={() => onChange(clampFontSize(scope, value - 1))}
      >
        <Minus className="h-3 w-3" aria-hidden="true" />
      </Button>
      <input
        type="range"
        min={limits.min}
        max={limits.max}
        step={1}
        value={value}
        aria-label="Font size in pixels"
        onChange={(e) => onChange(clampFontSize(scope, Number(e.target.value)))}
        className="h-4 min-w-0 flex-1 cursor-pointer accent-[var(--primary)]"
      />
      <Button
        size="icon-sm"
        variant="outline"
        aria-label="Increase font size"
        disabled={value >= limits.max}
        onClick={() => onChange(clampFontSize(scope, value + 1))}
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
      </Button>
      <span className="w-10 shrink-0 text-right font-mono text-[11px] text-[var(--muted-foreground)]">{value}px</span>
    </div>
  );
}

/**
 * Font color control: "Theme default" mode button, zinc/ink swatches
 * (theme-var chips resolved to hex on click), a native color picker seeded
 * with the live theme ink when no override is set, and a quick reset that
 * only shows while a custom color is active.
 */
function ColorControl({ value, onChange }: { value: string | null; onChange: (next: string | null) => void }) {
  // The native color input requires a hex value; when the scope is on
  // "theme default" we seed the picker with the live theme ink resolved at
  // runtime — never a hardcoded hex.
  const [inkSeed] = useState(() => resolveThemeVarToHex("--foreground"));
  const pickerValue = value ?? inkSeed;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="xs"
        variant={value === null ? "secondary" : "outline"}
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        Theme default
      </Button>
      <div className="flex items-center gap-1" role="group" aria-label="Ink tone swatches">
        {INK_SWATCH_VARS.map((varName) => (
          <button
            key={varName}
            type="button"
            title={`Use ${varName.slice(2)} ink`}
            aria-label={`Use ${varName.slice(2)} ink`}
            onClick={() => {
              const hex = resolveThemeVarToHex(varName);
              if (hex) onChange(hex);
            }}
            className="h-5 w-5 shrink-0 cursor-pointer rounded-full border border-[var(--border)] outline-none transition hover:scale-110 focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            style={{ background: `var(${varName})` }}
          />
        ))}
      </div>
      <input
        type="color"
        aria-label="Custom font color"
        title="Pick a custom font color"
        value={pickerValue ?? undefined}
        onChange={(e) => onChange(normalizeColorOverride(e.target.value))}
        className="h-6 w-8 shrink-0 cursor-pointer rounded border border-[var(--border)] bg-[var(--surface-raised)] p-0.5"
      />
      {value !== null ? (
        <Button size="xs" variant="ghost" onClick={() => onChange(null)} title="Reset font color to theme default">
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Reset
        </Button>
      ) : null}
    </div>
  );
}

/** One scope panel (App or Workbench) — prop-driven, rendered twice. */
function ScopePanel({
  scope,
  title,
  hint,
  prefs,
  onChange,
  onReset,
}: {
  scope: FontScope;
  title: string;
  hint: string;
  prefs: FontScopePrefs;
  onChange: (patch: Partial<FontScopePrefs>) => void;
  onReset: () => void;
}) {
  const limits = FONT_SIZE_LIMITS[scope];
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--foreground)]">{title}</div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted-foreground)]">{hint}</p>
        </div>
        <Button size="xs" variant="ghost" onClick={onReset} title={`Reset ${title} fonts to defaults`}>
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Reset
        </Button>
      </div>

      <div className="mt-3 space-y-3.5">
        <div>
          <div className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">Font family</div>
          <FamilySelect value={prefs.family} onChange={(family) => onChange({ family })} label={`${title} font family`} />
          {prefs.family === "custom" ? (
            <Input
              className="mt-2 w-full font-mono text-xs"
              value={prefs.customFamily}
              placeholder='"My Font", serif'
              aria-label={`${title} custom font-family CSS stack`}
              onChange={(e) => onChange({ customFamily: sanitizeFontFamily(e.target.value) })}
            />
          ) : null}
        </div>

        <div>
          <div className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">
            Font size ({limits.min}–{limits.max}px)
          </div>
          <SizeControl scope={scope} value={prefs.sizePx} onChange={(px) => onChange({ sizePx: px })} />
        </div>

        <div>
          <div className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">Font color</div>
          <ColorControl value={prefs.color} onChange={(color) => onChange({ color })} />
        </div>

        <div>
          <div className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">Preview</div>
          <div
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--card)] px-3 py-2"
            style={{
              fontFamily: resolveFontFamilyCss(prefs),
              fontSize: `${prefs.sizePx}px`,
              color: prefs.color ?? "var(--foreground)",
            }}
          >
            Noodlecup 0123456789 — The quick brown fox jumps over the lazy dog.
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → General → Fonts card: two side-by-side scope panels
 * (stacked on narrow screens) plus the global "Reset all fonts" action.
 */
export function FontSettingsSection() {
  const { prefs, updateScope, resetScope, resetAll } = useFontPrefs();
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-[var(--foreground)]">Fonts</div>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Separate font family, size, and color for the app chrome and the workbench surfaces. Left on
            “Theme default”, everything stays on the strict 3-tone zinc ink.
          </p>
        </div>
        <Button size="xs" variant="outline" onClick={resetAll} className="shrink-0">
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Reset all fonts
        </Button>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <ScopePanel
          scope="app"
          title="App Components"
          hint="Sidebar, activity rail, top bar, buttons, dialogs, menus, settings."
          prefs={prefs.app}
          onChange={(patch) => updateScope("app", patch)}
          onReset={() => resetScope("app")}
        />
        <ScopePanel
          scope="workbench"
          title="Workbench Components"
          hint="Chat timeline, markdown prose, process loops, code, diffs, terminal."
          prefs={prefs.workbench}
          onChange={(patch) => updateScope("workbench", patch)}
          onReset={() => resetScope("workbench")}
        />
      </div>
    </Card>
  );
}
