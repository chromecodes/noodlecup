/**
 * Pure persistence, sanitization, and validation logic for font management
 * (blueprint: docs/font-management-blueprint.md §2).
 *
 * Zero React and zero DOM coupling beyond the safe seams at the bottom:
 * every function takes plain data (plus optional injected storage / root /
 * event-target fakes for tests) and returns new values without mutating its
 * inputs. Storage under `noodlecup:font-prefs` is versioned; malformed or
 * throwing storage always falls back to the defaults — the app must never
 * fail to boot because of a bad preference blob.
 *
 * "Theme default" is a first-class state: `color === null` means the scope
 * renders with the strict 3-tone zinc ink (`--foreground`), and
 * `family === "system"` resolves to `var(--font-sans)` so the unset state
 * keeps dark/light switching fully automatic. `applyFontPrefsToRoot` only
 * writes inline CSS vars when a scope deviates from these defaults and
 * removes them again on reset.
 */

export const FONT_PREFS_KEY = "noodlecup:font-prefs";
export const FONT_PREFS_EVENT = "noodlecup:font-prefs-changed";
export const FONT_PREFS_VERSION = 1 as const;

/** The two independently configurable scopes. */
export type FontScope = "app" | "workbench";

export interface FontScopePrefs {
  /** Font stack id from FONT_FAMILY_PRESETS, or "custom" with customFamily set. */
  family: string;
  /** Optional sanitized custom CSS font-family string when family === "custom". */
  customFamily: string;
  /** Pixel size (App: 11–18, Workbench: 11–22). */
  sizePx: number;
  /** Optional validated CSS color override (#rrggbb or null for theme default). */
  color: string | null;
}

export interface FontPrefs {
  version: 1;
  app: FontScopePrefs;
  workbench: FontScopePrefs;
}

/** Structural storage seam so tests can inject an in-memory fake. */
export interface FontPrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Minimal seam for `applyFontPrefsToRoot` — `document.documentElement`
 * satisfies it; tests inject a fake `style` object.
 */
export interface FontPrefsStyleRoot {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

/** Minimal seam for `subscribeFontPrefs` (defaults to window/globalThis). */
export interface FontPrefsEventTarget {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface FontFamilyPreset {
  id: string;
  label: string;
  /** CSS font-family stack; `null` only for the `custom` preset. */
  css: string | null;
}

/**
 * The theme-default sans stack. Doubles as the `system` preset so the
 * default state resolves to exactly the unset CSS fallback — resetting a
 * scope removes its inline vars and the theme takes over again.
 */
export const SYSTEM_FONT_STACK = "var(--font-sans)";

export const FONT_FAMILY_PRESETS: readonly FontFamilyPreset[] = [
  { id: "system", label: "System", css: SYSTEM_FONT_STACK },
  {
    id: "inter",
    label: "Inter",
    css: '"Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    id: "sans-clean",
    label: "Clean sans",
    css: '"Helvetica Neue", Helvetica, Arial, ui-sans-serif, sans-serif',
  },
  {
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    css: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, ui-monospace, monospace',
  },
  { id: "fira-code", label: "Fira Code", css: '"Fira Code", "JetBrains Mono", ui-monospace, Menlo, monospace' },
  { id: "sf-mono", label: "SF Mono", css: '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace' },
  { id: "serif", label: "Serif", css: 'Georgia, "Times New Roman", Times, serif' },
  { id: "custom", label: "Custom…", css: null },
];

export const FONT_SCOPES: readonly FontScope[] = ["app", "workbench"];

/** Per-scope slider bounds (blueprint §2). */
export const FONT_SIZE_LIMITS: Record<FontScope, { min: number; max: number }> = {
  app: { min: 8, max: 20 },
  workbench: { min: 8, max: 20 },
};

/** Per-scope default sizes (blueprint §1 token table). */
export const DEFAULT_FONT_SIZE_PX: Record<FontScope, number> = { app: 13, workbench: 14 };

/** Bounds for user-typed custom font-family strings. */
export const MAX_CUSTOM_FAMILY_LENGTH = 160;

const COLOR_HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Characters that could break out of a CSS property value or inject rules. */
const UNSAFE_FAMILY_CHARS_RE = /[;{}<>\n\r]/g;

/**
 * Sanitize a user-typed custom `font-family` string: strips `; { } < > \n \r`,
 * collapses whitespace, bounds the length, and only keeps double quotes when
 * they are balanced (an odd count drops them all). Never throws.
 */
export function sanitizeFontFamily(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let out = raw.replace(UNSAFE_FAMILY_CHARS_RE, "");
  out = out.replace(/\s+/g, " ").replace(/\s+,/g, ",").trim();
  if (out.length > MAX_CUSTOM_FAMILY_LENGTH) out = out.slice(0, MAX_CUSTOM_FAMILY_LENGTH).trimEnd();
  const quoteCount = (out.match(/"/g) ?? []).length;
  if (quoteCount % 2 === 1) out = out.replace(/"/g, "");
  return out;
}

/** Strict `#rrggbb` check (case-insensitive); anything else — including null — is invalid here. */
export function isValidColorOverride(raw: unknown): boolean {
  return typeof raw === "string" && COLOR_HEX_RE.test(raw);
}

/**
 * Lowercase-normalized `#rrggbb` for valid input, otherwise `null` (which is
 * the theme-default state). Accepts `null`/`undefined`/garbage without throwing.
 */
export function normalizeColorOverride(raw: unknown): string | null {
  return typeof raw === "string" && COLOR_HEX_RE.test(raw) ? raw.toLowerCase() : null;
}

/**
 * Clamp a size into the scope's bounds. Non-finite input degrades to the
 * scope default; finite input is rounded to whole pixels.
 */
export function clampFontSize(scope: FontScope, px: number): number {
  const limits = FONT_SIZE_LIMITS[scope];
  if (!Number.isFinite(px)) return DEFAULT_FONT_SIZE_PX[scope];
  return Math.min(limits.max, Math.max(limits.min, Math.round(px)));
}

/** Look up a preset by id; unknown ids (future removals) resolve to undefined. */
export function presetById(id: string): FontFamilyPreset | undefined {
  return FONT_FAMILY_PRESETS.find((preset) => preset.id === id);
}

/**
 * Resolve the safe CSS `font-family` stack for a scope's prefs:
 * `custom` uses the sanitized custom stack (falling back to the system
 * stack when empty), every other id uses its preset, unknown ids fall back
 * to the system stack.
 */
export function resolveFontFamilyCss(scopePrefs: FontScopePrefs): string {
  if (scopePrefs.family === "custom") {
    const custom = sanitizeFontFamily(scopePrefs.customFamily);
    return custom.length > 0 ? custom : SYSTEM_FONT_STACK;
  }
  return presetById(scopePrefs.family)?.css ?? SYSTEM_FONT_STACK;
}

/** Fresh per-scope defaults: system family, default size, theme-default ink. */
export function defaultFontScopePrefs(scope: FontScope): FontScopePrefs {
  return { family: "system", customFamily: "", sizePx: DEFAULT_FONT_SIZE_PX[scope], color: null };
}

/** Fresh global defaults (also the "Reset all fonts" target). */
export function defaultFontPrefs(): FontPrefs {
  return {
    version: FONT_PREFS_VERSION,
    app: defaultFontScopePrefs("app"),
    workbench: defaultFontScopePrefs("workbench"),
  };
}

function normalizeScopePrefs(input: unknown, scope: FontScope): FontScopePrefs {
  const record: Record<string, unknown> =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const family =
    typeof record.family === "string" && presetById(record.family) ? record.family : "system";
  return {
    family,
    customFamily: sanitizeFontFamily(record.customFamily),
    sizePx: clampFontSize(scope, typeof record.sizePx === "number" ? record.sizePx : DEFAULT_FONT_SIZE_PX[scope]),
    color: normalizeColorOverride(record.color),
  };
}

/**
 * Coerce arbitrary input (parsed JSON, partial objects, garbage) into a valid
 * `FontPrefs`: unknown family ids degrade to `system`, sizes clamp into the
 * scope bounds, colors validate as `#rrggbb` or become `null`, and custom
 * family strings are sanitized. Never mutates the input.
 */
export function normalizeFontPrefs(input: unknown): FontPrefs {
  const record: Record<string, unknown> =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  return {
    version: FONT_PREFS_VERSION,
    app: normalizeScopePrefs(record.app, "app"),
    workbench: normalizeScopePrefs(record.workbench, "workbench"),
  };
}

/** Parse a stored JSON string (or already-parsed value); defaults on any failure. */
export function parseFontPrefs(raw: unknown): FontPrefs {
  if (typeof raw === "string") {
    if (raw.trim().length === 0) return defaultFontPrefs();
    try {
      return normalizeFontPrefs(JSON.parse(raw) as unknown);
    } catch {
      return defaultFontPrefs();
    }
  }
  if (raw === null || raw === undefined) return defaultFontPrefs();
  return normalizeFontPrefs(raw);
}

/** Serialized (normalized) form used for persistence. */
export function serializeFontPrefs(prefs: FontPrefs): string {
  return JSON.stringify(normalizeFontPrefs(prefs));
}

// ---- Safe storage seam (the only impure read/write path) ----

function defaultStorage(): FontPrefsStorage | undefined {
  try {
    const storage = (globalThis as { localStorage?: FontPrefsStorage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read prefs from storage. Any failure (missing/throwing/malformed) →
 * defaults. Never throws.
 */
export function readFontPrefs(storage?: FontPrefsStorage): FontPrefs {
  const store = storage ?? defaultStorage();
  if (!store) return defaultFontPrefs();
  try {
    return parseFontPrefs(store.getItem(FONT_PREFS_KEY));
  } catch {
    return defaultFontPrefs();
  }
}

function emitFontPrefsChanged(prefs: FontPrefs): void {
  const g = globalThis as {
    CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
    dispatchEvent?: (event: unknown) => boolean;
  };
  if (typeof g.dispatchEvent !== "function" || typeof g.CustomEvent !== "function") return;
  try {
    g.dispatchEvent(new g.CustomEvent(FONT_PREFS_EVENT, { detail: { prefs } }));
  } catch {
    /* ignore dispatch errors — persistence already landed */
  }
}

/**
 * Persist prefs (normalized first) and dispatch
 * `noodlecup:font-prefs-changed` so other components stay in sync.
 * Silently no-ops when storage is unavailable/throwing; resolves `true`
 * when the write landed.
 */
export function writeFontPrefs(prefs: FontPrefs, storage?: FontPrefsStorage): boolean {
  const store = storage ?? defaultStorage();
  if (!store) return false;
  try {
    const normalized = normalizeFontPrefs(prefs);
    store.setItem(FONT_PREFS_KEY, serializeFontPrefs(normalized));
    emitFontPrefsChanged(normalized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Subscribe to `noodlecup:font-prefs-changed`. The callback receives the
 * freshly read (normalized) prefs. Returns an unsubscribe function; no-ops
 * safely outside a browser (no event target available).
 */
export function subscribeFontPrefs(
  cb: (prefs: FontPrefs) => void,
  target?: FontPrefsEventTarget,
): () => void {
  const t: FontPrefsEventTarget | undefined =
    target ??
    (typeof (globalThis as { addEventListener?: unknown }).addEventListener === "function"
      ? (globalThis as unknown as FontPrefsEventTarget)
      : undefined);
  if (!t) return () => {};
  const handler = () => {
    cb(readFontPrefs());
  };
  try {
    t.addEventListener(FONT_PREFS_EVENT, handler);
  } catch {
    return () => {};
  }
  return () => {
    try {
      t.removeEventListener(FONT_PREFS_EVENT, handler);
    } catch {
      /* ignore */
    }
  };
}

// ---- Apply to root (inline CSS vars, removed when default) ----

const VAR_NAMES: Record<FontScope, { family: string; size: string; color: string }> = {
  app: { family: "--nc-app-font-family", size: "--nc-app-font-size", color: "--nc-app-font-color" },
  workbench: {
    family: "--nc-workbench-font-family",
    size: "--nc-workbench-font-size",
    color: "--nc-workbench-font-color",
  },
};

/** Default Tailwind v4 `--text-*` scale (px) scaled proportionally when App font size changes. */
export const APP_TEXT_SCALE_DEFAULTS_PX: ReadonlyArray<readonly [string, number]> = [
  ["--text-xs", 12],
  ["--text-sm", 14],
  ["--text-base", 16],
  ["--text-lg", 18],
  ["--text-xl", 20],
  ["--text-2xl", 24],
  ["--text-3xl", 30],
];

/**
 * Apply prefs as inline CSS vars on the root element (defaults to
 * `document.documentElement`):
 *
 * - family/size vars are set only when they deviate from the theme defaults
 *   (`var(--font-sans)`, 13px app / 14px workbench); otherwise removed.
 * - when `app.sizePx` deviates from `13px`, also writes `--nc-app-font-scale`
 *   and scaled Tailwind `--text-xs`..`--text-3xl` vars so app chrome scales
 *   smoothly without warping spacing/layout or touching the workbench scope.
 * - when `workbench.sizePx` deviates from `14px`, also writes
 *   `--nc-workbench-font-scale` (ratio over the workbench default); index.css
 *   uses it to rebase timeline text utilities onto the knob
 *   (docs/workbench-font-size-blueprint.md §2).
 * - the color var is set only for a validated `#rrggbb` override; `null`
 *   (theme default) removes it so `.dark`/`.light` ink switching keeps
 *   working seamlessly.
 *
 * Safe no-op when no root and no DOM are available.
 */
export function applyFontPrefsToRoot(prefs: FontPrefs, rootEl?: FontPrefsStyleRoot): void {
  const root: FontPrefsStyleRoot | undefined =
    rootEl ??
    (typeof document !== "undefined" ? (document.documentElement as unknown as FontPrefsStyleRoot) : undefined);
  if (!root?.style || typeof root.style.setProperty !== "function") return;
  const normalized = normalizeFontPrefs(prefs);
  for (const scope of FONT_SCOPES) {
    const scopePrefs = normalized[scope];
    const names = VAR_NAMES[scope];

    const familyCss = resolveFontFamilyCss(scopePrefs);
    if (familyCss === SYSTEM_FONT_STACK) root.style.removeProperty(names.family);
    else root.style.setProperty(names.family, familyCss);

    if (scopePrefs.sizePx === DEFAULT_FONT_SIZE_PX[scope]) {
      root.style.removeProperty(names.size);
      if (scope === "app") {
        root.style.removeProperty("--nc-app-font-scale");
        for (const [token] of APP_TEXT_SCALE_DEFAULTS_PX) root.style.removeProperty(token);
      }
      if (scope === "workbench") {
        // Workbench-scope mirror (docs/workbench-font-size-blueprint.md §2):
        // index.css scales timeline text utilities by this ratio; without it
        // the rules stay inactive and default rendering is untouched.
        root.style.removeProperty("--nc-workbench-font-scale");
      }
    } else {
      root.style.setProperty(names.size, `${scopePrefs.sizePx}px`);
      if (scope === "app") {
        const scale = scopePrefs.sizePx / DEFAULT_FONT_SIZE_PX.app;
        root.style.setProperty("--nc-app-font-scale", scale.toFixed(4));
        for (const [token, basePx] of APP_TEXT_SCALE_DEFAULTS_PX) {
          root.style.setProperty(token, `${(basePx * scale).toFixed(2)}px`);
        }
      }
      if (scope === "workbench") {
        const scale = scopePrefs.sizePx / DEFAULT_FONT_SIZE_PX.workbench;
        root.style.setProperty("--nc-workbench-font-scale", scale.toFixed(4));
      }
    }

    if (scopePrefs.color === null) root.style.removeProperty(names.color);
    else root.style.setProperty(names.color, scopePrefs.color);
  }
}
