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
  /** Full `vscode` manifest built from the package's real mapping. */
  readonly manifest: FileIconThemeManifest;
  /** Iconify icon name → inline SVG body + intrinsic size. */
  readonly bodies: IconBodyLookup;
}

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

/** Load (once, module-cached) the full vscode icon theme from the lazy chunk. */
export function loadVscodeIconData(): Promise<VscodeIconData> {
  cached ??= (async () => {
    const [
      { FileNamesToIcon },
      { FileExtensions1ToIcon },
      { FileExtensions2ToIcon },
      { FolderNamesToIcon },
      { DEFAULT_FILE, DEFAULT_FOLDER, DEFAULT_FOLDER_OPENED },
      iconsJson,
    ] = await Promise.all([
      import("vscode-icons-js/dist/generated/FileNamesToIcon.js"),
      import("vscode-icons-js/dist/generated/FileExtensions1ToIcon.js"),
      import("vscode-icons-js/dist/generated/FileExtensions2ToIcon.js"),
      import("vscode-icons-js/dist/generated/FolderNamesToIcon.js"),
      import("vscode-icons-js"),
      import("@iconify-json/vscode-icons/icons.json"),
    ] as const);
    const bodies = toBodyLookup(iconsJson.default as IconifyVscodeIconsJson);
    const input: VscodeIconMapsInput = {
      fileNames: FileNamesToIcon,
      fileExtensions: { ...FileExtensions1ToIcon, ...FileExtensions2ToIcon },
      folderNames: FolderNamesToIcon,
      folderNamesOpened: toFolderNamesOpened(FolderNamesToIcon, bodies),
      defaults: { file: DEFAULT_FILE, folder: DEFAULT_FOLDER, folderOpened: DEFAULT_FOLDER_OPENED },
    };
    return { manifest: buildVscodeIconThemeManifest(input), bodies };
  })();
  return cached;
}
