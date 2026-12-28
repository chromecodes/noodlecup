/**
 * Offline VS Code-style icon data for the default `vscode` file icon theme.
 *
 * Both sources are MIT-licensed npm packages (license fields verified):
 * - `vscode-icons-js` — the real file/folder → icon mapping generated from the
 *   vscode-icons project.
 * - `@iconify-json/vscode-icons` — the SVG path data (bodies) for every mapped
 *   icon (481/481 names covered).
 *
 * Everything here is dynamically imported so Vite emits it as a lazy chunk:
 * the main bundle only carries the small registry, and the mapping + bodies
 * load on first themed-icon render. No runtime CDN is ever touched.
 *
 * Resolution tiers mirror the package's own `getIconForFile` (dist/Index.js):
 * exact fileNames → two-level suffixes (`d.ts`, `js.map`) → one-level
 * extensions → **`LanguagesToIcon`** (409 language entries: `md`, `ts`, `js`,
 * `css`, `py`, `rs`, `go`, `sh`, `sql`, `yaml`, `toml`, `env`, `txt`, `xml`, …)
 * → default. The language tier is loaded here too — it carries every core
 * language extension and is missing from the `FileExtensions1/2ToIcon` maps.
 */

import type { FileIconThemeManifest, IconBodyLookup, VscodeIconMapsInput } from "./fileIconThemes.js";
import { buildVscodeIconThemeManifest } from "./fileIconThemes.js";

/** Iconify JSON shape (subset) for the vscode-icons collection. */
interface IconifyVscodeIconsJson {
  readonly prefix: string;
  readonly width?: number;
  readonly height?: number;
  readonly icons: Readonly<Record<string, { readonly body: string; readonly width?: number; readonly height?: number }>>;
  readonly aliases?: Readonly<Record<string, { readonly parent: string; readonly width?: number; readonly height?: number }>>;
}

export interface VscodeIconData {
  /** Full `vscode` manifest (dark-surface icon variants) from the real mapping. */
  readonly manifest: FileIconThemeManifest;
  /** Same mapping with light-surface icon variants where the pack ships both. */
  readonly manifestLight: FileIconThemeManifest;
  /** Iconify icon name → inline SVG body + intrinsic size. */
  readonly bodies: IconBodyLookup;
}

/**
 * Unwrap one named export from a dynamically imported module, tolerating both
 * the dev (ESM namespace) and the Vite production shapes: CommonJS modules
 * arrive as `mod.default` (module.exports) with `__esModule`, and Vite's
 * `__toESM` interop copies named exports onto the namespace. Missing exports
 * return `undefined` so the caller can fail loudly instead of destructuring a
 * `TypeError` into a silent catch.
 */
export function unwrapExport<T>(mod: unknown, name: string): T | undefined {
  if (!mod || typeof mod !== "object") return undefined;
  const direct = (mod as Record<string, unknown>)[name];
  if (direct !== undefined) return direct as T;
  const def = (mod as Record<string, unknown>).default;
  if (def && typeof def === "object") {
    const viaDefault = (def as Record<string, unknown>)[name];
    if (viaDefault !== undefined) return viaDefault as T;
  }
  return undefined;
}

/**
 * Upstream-vscode-icons supplement for common mappings that the generated
 * `vscode-icons-js@11.6.1` maps dropped. Every entry below was verified
 * against the upstream MIT `vscode-icons` metadata
 * (`src/iconsManifest/languages.ts` + `src/iconsManifest/supportedExtensions.ts`,
 * master) and every target icon body was verified present in
 * `@iconify-json/vscode-icons`. Package data always wins over this table —
 * it only fills gaps. Bare `*.lock` deliberately stays unmapped: upstream
 * ships no generic lock icon (only per-tool lock filenames, below).
 */
export const UPSTREAM_FILENAME_SUPPLEMENT: Readonly<Record<string, string>> = {
  // languages.dockerfile → icon `docker` (knownFilenames Dockerfile, .dev/.prod/.test)
  dockerfile: "file_type_docker.svg",
  "dockerfile.dev": "file_type_docker.svg",
  "dockerfile.prod": "file_type_docker.svg",
  "dockerfile.test": "file_type_docker.svg",
  // languages.makefile → icon `makefile` (knownFilenames Makefile, GNUmakefile, …)
  makefile: "file_type_makefile.svg",
  gnumakefile: "file_type_makefile.svg",
  // supportedExtensions `readme` (filenamesGlob readme/README × md/txt/rst/markdown)
  "readme.md": "file_type_readme.svg",
  // supportedExtensions `changelog` (filenamesGlob changelog × md/txt/rst)
  "changelog.md": "file_type_changelog.svg",
  // supportedExtensions `license` (filenamesGlob LICENSE/copying × md/rst/txt)
  "license.md": "file_type_license.svg",
  // supportedExtensions `contributing` (filenamesGlob CONTRIBUTING × md/rst/txt)
  "contributing.md": "file_type_contributing.svg",
  // supportedExtensions `codeofconduct` (filenamesGlob CODE_OF_CONDUCT × md)
  "code_of_conduct.md": "file_type_codeofconduct.svg",
  // supportedExtensions `bun` (filenamesGlob bun × extensionsGlob lock/lockb)
  "bun.lock": "file_type_bun.svg",
  // supportedExtensions `cargo` (filenamesGlob Cargo × extensionsGlob toml/lock)
  "cargo.lock": "file_type_cargo.svg",
  // supportedExtensions `deno` (filenamesGlob deno × extensionsGlob json/lock)
  "deno.lock": "file_type_deno.svg",
  // supportedExtensions `composer` (filenamesGlob composer × extensionsGlob json/lock)
  "composer.lock": "file_type_composer.svg",
  // supportedExtensions `bundler` (filenamesGlob gemfile × extensionsGlob lock)
  "gemfile.lock": "file_type_bundler.svg",
};

/** Extension-tier supplement (same verification provenance as the filenames). */
export const UPSTREAM_EXTENSION_SUPPLEMENT: Readonly<Record<string, string>> = {
  // languages.javascript knownExtensions also lists `mjs` and `cjs`
  cjs: "file_type_js.svg",
  mjs: "file_type_js.svg",
  // languages.typescript knownExtensions: ['ts', 'mts', 'cts']
  mts: "file_type_typescript.svg",
  cts: "file_type_typescript.svg",
  // languages.graphql (VS Code `graphql` language contributes .graphql/.graphqls;
  // the generated maps only kept the `gql` extension)
  graphql: "file_type_graphql.svg",
};

function toBodyLookup(json: IconifyVscodeIconsJson): IconBodyLookup {
  const defaultWidth = json.width ?? 16;
  const defaultHeight = json.height ?? 16;
  const bodies = new Map<string, { body: string; width: number; height: number }>();
  for (const [name, icon] of Object.entries(json.icons)) {
    bodies.set(name, {
      body: icon.body,
      width: icon.width ?? defaultWidth,
      height: icon.height ?? defaultHeight,
    });
  }
  for (const [name, alias] of Object.entries(json.aliases ?? {})) {
    const parent = json.icons[alias.parent];
    if (!parent || bodies.has(name)) continue;
    bodies.set(name, {
      body: parent.body,
      width: alias.width ?? parent.width ?? defaultWidth,
      height: alias.height ?? parent.height ?? defaultHeight,
    });
  }
  return bodies;
}

/**
 * Derive the expanded-folder map from the collapsed one: vscode-icons names
 * opened variants `<icon>_opened.svg`. Only names whose opened body actually
 * exists in the pack are kept, so unexpanded names fall back gracefully.
 */
function toFolderNamesOpened(
  folderNames: Readonly<Record<string, string>>,
  bodies: IconBodyLookup,
): Record<string, string> {
  const opened: Record<string, string> = {};
  for (const [name, iconFile] of Object.entries(folderNames)) {
    const candidate = iconFile.replace(/\.svg$/, "_opened.svg");
    const key = candidate.replace(/\.svg$/, "").replace(/_/g, "-");
    if (bodies.has(key)) opened[name] = candidate;
  }
  return opened;
}

let cached: Promise<VscodeIconData> | null = null;

/**
 * Load (once, module-cached) the full vscode icon theme from the lazy chunk.
 * Rejects with a descriptive error when any required generated map is missing
 * from the bundle — callers log the failure instead of swallowing it.
 */
export function loadVscodeIconData(): Promise<VscodeIconData> {
  cached ??= (async () => {
    const [
      fileNamesMod,
      fileExtensions1Mod,
      fileExtensions2Mod,
      languagesMod,
      folderNamesMod,
      indexMod,
      iconsJsonMod,
    ] = await Promise.all([
      import("vscode-icons-js/dist/generated/FileNamesToIcon.js"),
      import("vscode-icons-js/dist/generated/FileExtensions1ToIcon.js"),
      import("vscode-icons-js/dist/generated/FileExtensions2ToIcon.js"),
      import("vscode-icons-js/dist/generated/LanguagesToIcon.js"),
      import("vscode-icons-js/dist/generated/FolderNamesToIcon.js"),
      import("vscode-icons-js"),
      import("@iconify-json/vscode-icons/icons.json"),
    ] as const);

    // CJS interop guard: unwrap each required export (direct or via `default`)
    // and fail with the exact missing names rather than a TypeError buried in
    // a silent catch.
    const FileNamesToIcon = unwrapExport<Record<string, string>>(fileNamesMod, "FileNamesToIcon");
    const FileExtensions1ToIcon = unwrapExport<Record<string, string>>(fileExtensions1Mod, "FileExtensions1ToIcon");
    const FileExtensions2ToIcon = unwrapExport<Record<string, string>>(fileExtensions2Mod, "FileExtensions2ToIcon");
    const LanguagesToIcon = unwrapExport<Record<string, string>>(languagesMod, "LanguagesToIcon");
    const FolderNamesToIcon = unwrapExport<Record<string, string>>(folderNamesMod, "FolderNamesToIcon");
    const DEFAULT_FILE = unwrapExport<string>(indexMod, "DEFAULT_FILE");
    const DEFAULT_FOLDER = unwrapExport<string>(indexMod, "DEFAULT_FOLDER");
    const DEFAULT_FOLDER_OPENED = unwrapExport<string>(indexMod, "DEFAULT_FOLDER_OPENED");

    const required = {
      FileNamesToIcon,
      FileExtensions1ToIcon,
      FileExtensions2ToIcon,
      LanguagesToIcon,
      FolderNamesToIcon,
      DEFAULT_FILE,
      DEFAULT_FOLDER,
      DEFAULT_FOLDER_OPENED,
    };
    const missing = Object.entries(required)
      .filter(([, value]) => value === undefined)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(`vscode-icons-js generated maps incomplete (missing: ${missing.join(", ")})`);
    }
    // Validation above guarantees every entry is defined.
    const verified = required as {
      FileNamesToIcon: Record<string, string>;
      FileExtensions1ToIcon: Record<string, string>;
      FileExtensions2ToIcon: Record<string, string>;
      LanguagesToIcon: Record<string, string>;
      FolderNamesToIcon: Record<string, string>;
      DEFAULT_FILE: string;
      DEFAULT_FOLDER: string;
      DEFAULT_FOLDER_OPENED: string;
    };

    const iconsJson = iconsJsonMod.default as unknown as IconifyVscodeIconsJson;
    const bodies = toBodyLookup(iconsJson);
    const input: VscodeIconMapsInput = {
      fileNames: { ...UPSTREAM_FILENAME_SUPPLEMENT, ...verified.FileNamesToIcon },
      // Merge order mirrors dist/Index.js: language tier lowest, two-level
      // suffixes highest (longest-suffix matching keeps the order intact).
      fileExtensions: {
        ...UPSTREAM_EXTENSION_SUPPLEMENT,
        ...verified.LanguagesToIcon,
        ...verified.FileExtensions1ToIcon,
        ...verified.FileExtensions2ToIcon,
      },
      folderNames: verified.FolderNamesToIcon,
      folderNamesOpened: toFolderNamesOpened(verified.FolderNamesToIcon, bodies),
      defaults: {
        file: verified.DEFAULT_FILE,
        folder: verified.DEFAULT_FOLDER,
        folderOpened: verified.DEFAULT_FOLDER_OPENED,
      },
    };
    return {
      manifest: buildVscodeIconThemeManifest(input, { bodies, preferLightVariants: false }),
      manifestLight: buildVscodeIconThemeManifest(input, { bodies, preferLightVariants: true }),
      bodies,
    };
  })();
  return cached;
}
