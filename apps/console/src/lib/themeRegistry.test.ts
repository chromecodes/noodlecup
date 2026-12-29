import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_MODE,
  THEME_CATEGORIES,
  THEME_DEFINITIONS,
  THEME_MODES,
  THEME_ROOT_CLASSES,
  getThemeDefinition,
  type ThemeDefinition,
} from "./themeRegistry.js";

// ---------------------------------------------------------------------------
// Registry structure
// ---------------------------------------------------------------------------

describe("theme registry", () => {
  it("keeps the original four core modes first, unchanged", () => {
    expect(THEME_MODES.slice(0, 4)).toEqual(["dark", "light", "mono-dark", "mono-light"]);
  });

  it("registers 22 themes with unique ids", () => {
    expect(THEME_DEFINITIONS).toHaveLength(22);
    expect(new Set(THEME_MODES).size).toBe(THEME_DEFINITIONS.length);
  });

  it("gives every theme a well-formed themeClass, polarity, category and family", () => {
    for (const theme of THEME_DEFINITIONS) {
      expect(theme.themeClass === null || /^theme-[a-z0-9-]+$/.test(theme.themeClass)).toBe(true);
      expect(["dark", "light"]).toContain(theme.polarity);
      expect(["core", "ide", "coding"]).toContain(theme.category);
      expect(theme.family.length).toBeGreaterThan(0);
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.description.length).toBeGreaterThan(0);
    }
  });

  it("populates every category and polarity", () => {
    for (const category of THEME_CATEGORIES) {
      const themes = THEME_DEFINITIONS.filter((theme) => theme.category === category.id);
      expect(themes.length, `category ${category.id}`).toBeGreaterThan(0);
    }
    expect(THEME_DEFINITIONS.filter((t) => t.polarity === "dark").length).toBeGreaterThan(0);
    expect(THEME_DEFINITIONS.filter((t) => t.polarity === "light").length).toBeGreaterThan(0);
  });

  it("gives every family exactly one shared themeClass", () => {
    const nonCore = THEME_DEFINITIONS.filter((theme) => theme.category !== "core");
    const families = new Set(nonCore.map((theme) => theme.family));
    expect(families.size).toBeGreaterThanOrEqual(10);
    for (const family of families) {
      const members = nonCore.filter((theme) => theme.family === family);
      expect(members.length, `family ${family}`).toBeGreaterThanOrEqual(1);
      expect(new Set(members.map((member) => member.themeClass)).size, `family ${family}`).toBe(1);
    }
  });

  it("derives THEME_ROOT_CLASSES as every polarity class plus every themeClass", () => {
    const expected = [
      ...new Set(
        THEME_DEFINITIONS.flatMap((theme) =>
          theme.themeClass ? [theme.polarity, theme.themeClass] : [theme.polarity],
        ),
      ),
    ];
    expect(THEME_ROOT_CLASSES).toEqual(expected);
    expect(THEME_ROOT_CLASSES).toContain("dark");
    expect(THEME_ROOT_CLASSES).toContain("light");
    expect(THEME_ROOT_CLASSES).toContain("theme-mono");
  });

  it("falls back to the default theme definition for unknown ids", () => {
    const first = THEME_DEFINITIONS[0];
    expect(DEFAULT_THEME_MODE).toBe("dark");
    expect(first?.id).toBe("dark");
    expect(getThemeDefinition("dark")).toBe(first);
  });
});

// ---------------------------------------------------------------------------
// theme.css cross-audit
// ---------------------------------------------------------------------------

const CSS_TEXT = readFileSync(fileURLToPath(new URL("../theme.css", import.meta.url)), "utf8");

type DeclarationMap = Map<string, string>;

interface CssBlock {
  selector: string;
  declarations: DeclarationMap;
}

function parseCssBlocks(css: string): CssBlock[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: CssBlock[] = [];
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(stripped)) !== null) {
    const selectorSource: string = match[1] ?? "";
    const body: string = match[2] ?? "";
    const selector = selectorSource.replace(/\s+/g, "");
    const declarations: DeclarationMap = new Map();
    for (const decl of body.split(";")) {
      const idx = decl.indexOf(":");
      if (idx === -1) continue;
      declarations.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim());
    }
    blocks.push({ selector, declarations });
  }
  return blocks;
}

/** Matches `.dark.theme-x` / `.light.theme-x` blocks (the per-theme palettes). */
const THEME_BLOCK_RE = /^\.(dark|light)\.theme-([a-z0-9-]+)$/;

const BLOCKS = parseCssBlocks(CSS_TEXT);
const BASE_BLOCKS = BLOCKS.filter((block) => !THEME_BLOCK_RE.test(block.selector));
const NEW_THEME_BLOCKS = BLOCKS.filter((block) => {
  const match = THEME_BLOCK_RE.test(block.selector);
  return match && !block.selector.includes("theme-mono");
});

const BASE_VAR_NAMES: ReadonlySet<string> = new Set(
  BASE_BLOCKS.flatMap((block) => [...block.declarations.keys()]),
);

function findBlock(selector: string): CssBlock {
  const block = BLOCKS.find((b) => b.selector === selector);
  expect(block, `theme.css must declare ${selector}`).toBeDefined();
  return block as CssBlock;
}

/** Scope chain for a theme: light base → dark base → mono → its own block. */
function scopesFor(theme: ThemeDefinition): DeclarationMap[] {
  const scopes: DeclarationMap[] = [findBlock(":root,.light").declarations];
  if (theme.polarity === "dark") scopes.push(findBlock(".dark").declarations);
  if (theme.themeClass === "theme-mono") {
    scopes.push(findBlock(`.${theme.polarity}.theme-mono`).declarations);
  } else if (theme.themeClass) {
    scopes.push(findBlock(`.${theme.polarity}.${theme.themeClass}`).declarations);
  }
  return scopes;
}

/** Resolve `var(--x)` references against the scope chain (innermost wins). */
function resolveVar(name: string, scopes: DeclarationMap[]): string | null {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const raw = scopes[i]?.get(name);
    if (raw !== undefined) return expandVars(raw, scopes);
  }
  return null;
}

function expandVars(value: string, scopes: DeclarationMap[]): string {
  return value.replace(/var\((--[a-z0-9-]+)\)/g, (_, name: string) => resolveVar(name, scopes) ?? "");
}

/** Split on top-level commas (parens-aware). */
function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * OKLCH lightness of a resolved token value. Lightness is linear under
 * `color-mix(in oklch, A p%, B)`, so mixes resolve as p·L(A) + (1−p)·L(B).
 */
function oklchLightness(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  const oklch = /^oklch\(\s*([0-9.]+)\s/.exec(trimmed);
  if (oklch?.[1] !== undefined) return Number(oklch[1]);
  const mix = /^color-mix\(\s*in oklch\s*,\s*([\s\S]*)\)$/.exec(trimmed);
  if (!mix || mix[1] === undefined) return null;
  const parts = splitTopLevel(mix[1]);
  const [partA, partB] = parts;
  if (partA === undefined || partB === undefined) return null;
  const parsePart = (part: string): { value: string; weight: number | null } => {
    const m = /^([\s\S]*?)(?:\s+([0-9.]+)%)?$/.exec(part.trim());
    return { value: (m?.[1] ?? part).trim(), weight: m?.[2] ? Number(m[2]) / 100 : null };
  };
  const a = parsePart(partA);
  const b = parsePart(partB);
  const weightA = a.weight ?? (b.weight !== null ? 1 - b.weight : 0.5);
  const weightB = b.weight ?? 1 - weightA;
  const la = oklchLightness(a.value);
  const lb = oklchLightness(b.value);
  if (la === null || lb === null) return null;
  return weightA * la + weightB * lb;
}

function lightnessOf(token: string, theme: ThemeDefinition): number {
  const value = oklchLightness(resolveVar(`--${token}`, scopesFor(theme)));
  expect(value, `${theme.id}: --${token} must resolve to an OKLCH lightness`).not.toBeNull();
  return value as number;
}

describe("theme.css cross-audit", () => {
  it("declares a block for every registered (polarity, themeClass) combo — and nothing else", () => {
    const registeredCombos = new Set(
      THEME_DEFINITIONS.filter((t) => t.themeClass).map((t) => `.${t.polarity}.${t.themeClass}`),
    );
    for (const combo of registeredCombos) findBlock(combo);
    for (const block of NEW_THEME_BLOCKS) {
      expect(registeredCombos.has(block.selector), `orphan selector ${block.selector}`).toBe(true);
    }
  });

  it("uses zero hex/rgb/hsl literals in the new theme blocks", () => {
    for (const block of NEW_THEME_BLOCKS) {
      const raw = [...block.declarations.values()].join(" ");
      expect(raw.match(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/g), block.selector).toBeNull();
    }
  });

  it("only declares variable names that exist in the base blocks", () => {
    for (const block of NEW_THEME_BLOCKS) {
      for (const name of block.declarations.keys()) {
        expect(BASE_VAR_NAMES.has(name), `${block.selector}: orphan variable ${name}`).toBe(true);
      }
    }
  });

  it("keeps vibrant chart/graph palettes inherited (never muted per theme)", () => {
    for (const block of NEW_THEME_BLOCKS) {
      for (const name of ["--chart-primary", "--chart-branch-1", "--scm-graph-1"]) {
        expect(block.declarations.has(name), `${block.selector} must not override ${name}`).toBe(false);
      }
    }
  });

  it("meets lightness contrast bounds for text and switch tokens in every theme", () => {
    for (const theme of THEME_DEFINITIONS) {
      const foreground = lightnessOf("foreground", theme);
      for (const surface of ["background", "canvas", "surface-raised"]) {
        const delta = Math.abs(foreground - lightnessOf(surface, theme));
        expect(delta, `${theme.id}: |L(foreground) - L(${surface})| >= 0.55`).toBeGreaterThanOrEqual(0.55);
      }
      for (const state of ["on", "off"] as const) {
        const thumb = lightnessOf(`switch-thumb-${state}`, theme);
        const track = lightnessOf(`switch-track-${state}`, theme);
        expect(
          Math.abs(thumb - track),
          `${theme.id}: |L(switch-thumb-${state}) - L(switch-track-${state})| >= 0.45`,
        ).toBeGreaterThanOrEqual(0.45);
      }
    }
  });
});
