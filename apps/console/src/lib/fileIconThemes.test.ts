import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_ICON_THEMES,
  buildVscodeIconThemeManifest,
  DEFAULT_FILE_ICON_THEME_ID,
  mergePluginIconThemes,
  normalizeIconThemeId,
  parseIconThemeContribution,
  readFileIconThemePref,
  pickVariantIconFile,
  resolveFileIconDef,
  resolveFolderIconDef,
  resolveIconSource,
  vscodeIconFileToBundleSource,
  writeFileIconThemePref,
  type FileIconThemeManifest,
  type VscodeIconMapsInput,
} from "./fileIconThemes.js";

/** Synthetic VS Code-style manifest mirroring the schema's shape. */
function syntheticTheme(overrides: Partial<FileIconThemeManifest> = {}): FileIconThemeManifest {
  return {
    id: "test.theme",
    label: "Test Theme",
    source: "plugin",
    renderer: "svg",
    file: "_file",
    folder: "_folder",
    folderExpanded: "_folder_open",
    fileNames: {
      "package.json": "_npm",
      "dockerfile": "_docker",
      ".env": "_env",
    },
    fileExtensions: {
      ts: "_ts",
      "d.ts": "_dts",
      "spec.ts": "_spec_ts",
      md: "_md",
    },
    folderNames: { src: "_src", docs: "_docs" },
    folderNamesExpanded: { src: "_src_open" },
    iconDefinitions: {
      _file: { source: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E" },
      _npm: { source: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E" },
      _ts: { source: "bundle:vscode-icons:file-type-typescript" },
    },
    ...overrides,
  };
}

describe("file icon theme resolution — files", () => {
  it("prefers fileNames over fileExtensions over the default", () => {
    const theme = syntheticTheme();
    expect(resolveFileIconDef(theme, "package.json")).toBe("_npm");
    expect(resolveFileIconDef(theme, "notes.md")).toBe("_md");
    expect(resolveFileIconDef(theme, "mystery.xyz")).toBe("_file");
  });

  it("matches the longest dot-suffix first (d.ts, spec.ts)", () => {
    const theme = syntheticTheme();
    expect(resolveFileIconDef(theme, "schema.d.ts")).toBe("_dts");
    expect(resolveFileIconDef(theme, "app.spec.ts")).toBe("_spec_ts");
    expect(resolveFileIconDef(theme, "plain.ts")).toBe("_ts");
  });

  it("is case-insensitive on basenames, extensions, and folders", () => {
    const theme = syntheticTheme();
    expect(resolveFileIconDef(theme, "PACKAGE.JSON")).toBe("_npm");
    expect(resolveFileIconDef(theme, "README.MD")).toBe("_md");
    expect(resolveFolderIconDef(theme, "SRC", false)).toBe("_src");
    expect(resolveFolderIconDef(theme, "Docs", true)).toBe("_docs");
  });

  it("handles dotless names, paths with separators, and empty basenames", () => {
    const theme = syntheticTheme();
    expect(resolveFileIconDef(theme, "Dockerfile")).toBe("_docker");
    expect(resolveFileIconDef(theme, "src/lib/util.ts")).toBe("_ts");
    expect(resolveFileIconDef(theme, "C:\\docs\\README.md")).toBe("_md");
    expect(resolveFileIconDef(theme, "")).toBe("_file");
  });

  it("falls back to `file` when lookup maps are absent", () => {
    const bare = syntheticTheme({ fileNames: undefined, fileExtensions: undefined });
    expect(resolveFileIconDef(bare, "anything.ts")).toBe("_file");
  });
});

describe("file icon theme resolution — folders", () => {
  it("uses folderNames when collapsed and folderNamesExpanded when expanded", () => {
    const theme = syntheticTheme();
    expect(resolveFolderIconDef(theme, "src", false)).toBe("_src");
    expect(resolveFolderIconDef(theme, "src", true)).toBe("_src_open");
  });

  it("falls back from folderNamesExpanded to folderNames, then to defaults", () => {
    const theme = syntheticTheme();
    // `docs` has no expanded variant: expanded falls back to the closed def.
    expect(resolveFolderIconDef(theme, "docs", true)).toBe("_docs");
    // Unknown folder: expanded → folderExpanded, collapsed → folder.
    expect(resolveFolderIconDef(theme, "random", true)).toBe("_folder_open");
    expect(resolveFolderIconDef(theme, "random", false)).toBe("_folder");
  });

  it("uses folderExpanded ?? folder when folderExpanded is absent", () => {
    const theme = syntheticTheme({ folderExpanded: undefined });
    expect(resolveFolderIconDef(theme, "random", true)).toBe("_folder");
  });
});

describe("resolveIconSource — safe URL guard", () => {
  it("passes safe data URIs through and rejects unsafe sources", () => {
    const theme = syntheticTheme({
      iconDefinitions: {
        _ok: { source: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E" },
        _js: { source: "javascript:alert(1)" },
        _remote: { source: "https://cdn.example.com/x.svg" },
        _remoteHttp: { source: "http://cdn.example.com/x.svg" },
        _html: { source: "data:text/html,%3Cscript%3E" },
      },
    });
    expect(resolveIconSource(theme, "_ok", null)).toEqual({
      kind: "uri",
      uri: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
    });
    expect(resolveIconSource(theme, "_js", null)).toBeUndefined();
    expect(resolveIconSource(theme, "_remote", null)).toBeUndefined();
    expect(resolveIconSource(theme, "_remoteHttp", null)).toBeUndefined();
    expect(resolveIconSource(theme, "_html", null)).toBeUndefined();
    expect(resolveIconSource(theme, "_missing", null)).toBeUndefined();
  });

  it("resolves bundle refs against the loaded body lookup only", () => {
    const theme = syntheticTheme();
    const bodies = new Map([["file-type-typescript", { body: "<path/>", width: 32, height: 32 }]]);
    expect(resolveIconSource(theme, "_ts", bodies)).toEqual({
      kind: "body",
      body: "<path/>",
      width: 32,
      height: 32,
    });
    // Not yet loaded / unknown collection → graceful fallback signal.
    expect(resolveIconSource(theme, "_ts", null)).toBeUndefined();
    expect(resolveIconSource(theme, "_ts", new Map())).toBeUndefined();
  });
});

describe("icon theme registry — prefs & fallback", () => {
  const memoryStorage = (): Storage => {
    const data = new Map<string, string>();
    return {
      get length() { return data.size; },
      clear: () => data.clear(),
      getItem: (key) => data.get(key) ?? null,
      key: () => null,
      removeItem: (key) => { data.delete(key); },
      setItem: (key, value) => { data.set(key, value); },
    };
  };
  const originalStorage = globalThis.localStorage;
  afterEach(() => {
    globalThis.localStorage = originalStorage;
  });

  it("persists and reads the selected theme id", () => {
    globalThis.localStorage = memoryStorage();
    expect(readFileIconThemePref()).toBe(DEFAULT_FILE_ICON_THEME_ID);
    writeFileIconThemePref("monochrome");
    expect(readFileIconThemePref()).toBe("monochrome");
  });

  it("falls back to vscode for unknown, corrupt, or uninstalled plugin themes", () => {
    const available = new Set(["vscode", "monochrome"]);
    expect(normalizeIconThemeId("monochrome", available)).toBe("monochrome");
    expect(normalizeIconThemeId("some-uninstalled-plugin-theme", available)).toBe("vscode");
    expect(normalizeIconThemeId("", available)).toBe("vscode");
    expect(normalizeIconThemeId('{"evil":true}', available)).toBe("vscode");
    expect(normalizeIconThemeId(null, available)).toBe("vscode");
    expect(normalizeIconThemeId(undefined, available)).toBe("vscode");
    // Corrupt stored value never leaks into the registry decision.
    globalThis.localStorage = memoryStorage();
    globalThis.localStorage.setItem("noodlecup:file-icon-theme", "ghost-theme");
    expect(normalizeIconThemeId(readFileIconThemePref(), available)).toBe("vscode");
  });
});

describe("icon theme registry — plugin merge & registration", () => {
  it("registers validated plugin themes after the builtins", () => {
    const merged = mergePluginIconThemes(BUILTIN_ICON_THEMES, [syntheticTheme()]);
    expect(merged.map((theme) => theme.id)).toEqual(["vscode", "monochrome", "test.theme"]);
    expect(merged[2]?.source).toBe("plugin");
    expect(merged[2]?.renderer).toBe("svg");
  });

  it("skips invalid contributions without breaking the registry", () => {
    const merged = mergePluginIconThemes(BUILTIN_ICON_THEMES, [
      { id: "Bad Id!", label: "Bad", file: "_f", folder: "_d" },
      { id: "unsafe", label: "Unsafe", file: "_f", folder: "_d", iconDefinitions: { _f: { source: "javascript:x" } } },
      null,
      "garbage",
      syntheticTheme(),
    ]);
    expect(merged.map((theme) => theme.id)).toEqual(["vscode", "monochrome", "test.theme"]);
  });

  it("never lets plugin themes override builtin ids and dedupes repeats", () => {
    const impostor = syntheticTheme({ id: "vscode", label: "Fake VS Code" });
    const merged = mergePluginIconThemes(BUILTIN_ICON_THEMES, [impostor, syntheticTheme(), syntheticTheme()]);
    expect(merged.map((theme) => theme.id)).toEqual(["vscode", "monochrome", "test.theme"]);
    expect(merged.find((theme) => theme.id === "vscode")?.label).toBe("VS Code Icons");
  });

  it("keeps plugin themes visible for the Settings selector (data-driven list)", () => {
    const merged = mergePluginIconThemes(BUILTIN_ICON_THEMES, [
      syntheticTheme({ id: "acme.seti", label: "Acme Seti" }),
    ]);
    expect(merged).toHaveLength(3);
    expect(merged[2]?.label).toBe("Acme Seti");
  });
});

describe("vscode theme manifest built from the package's real mapping", () => {
  const input: VscodeIconMapsInput = {
    fileNames: { "package.json": "file_type_npm.svg", "Dockerfile": "docker.svg" }, // mixed-case key → lowercased
    fileExtensions: { ts: "file_type_typescript.svg", "js.map": "file_type_map.svg" },
    folderNames: { src: "folder_type_src.svg", docs: "folder_docs.svg" },
    folderNamesOpened: { src: "folder_type_src_opened.svg" },
    defaults: { file: "default_file.svg", folder: "default_folder.svg", folderOpened: "default_folder_opened.svg" },
  };

  it("derives lookup maps and iconDefinitions with no hardcoded switches", () => {
    const manifest = buildVscodeIconThemeManifest(input);
    expect(manifest.id).toBe("vscode");
    expect(manifest.renderer).toBe("svg");
    expect(manifest.fileNames).toEqual({ "package.json": "file_type_npm", dockerfile: "docker" });
    expect(manifest.fileExtensions).toEqual({ ts: "file_type_typescript", "js.map": "file_type_map" });
    expect(manifest.folderNames).toEqual({ src: "folder_type_src", docs: "folder_docs" });
    expect(manifest.folderNamesExpanded).toEqual({ src: "folder_type_src_opened" });
    expect(manifest.file).toBe("default_file");
    expect(manifest.folder).toBe("default_folder");
    expect(manifest.folderExpanded).toBe("default_folder_opened");
    // Every referenced definition exists and points at the bundled offline pack.
    for (const def of Object.values(manifest.iconDefinitions ?? {})) {
      expect(def.source.startsWith("bundle:vscode-icons:")).toBe(true);
    }
    expect(manifest.iconDefinitions?.["file_type_typescript"]).toEqual({
      source: "bundle:vscode-icons:file-type-typescript",
    });
  });

  it("maps icon files to hyphenated bundle refs and round-trips through resolveIconSource", () => {
    expect(vscodeIconFileToBundleSource("folder_type_src_opened.svg")).toBe(
      "bundle:vscode-icons:folder-type-src-opened",
    );
    const manifest = buildVscodeIconThemeManifest(input);
    const bodies = new Map([["file-type-typescript", { body: "<path/>", width: 32, height: 32 }]]);
    const resolved = resolveIconSource(manifest, resolveFileIconDef(manifest, "a.ts"), bodies);
    expect(resolved).toEqual({ kind: "body", body: "<path/>", width: 32, height: 32 });
  });
});

describe("theme-aware light/dark icon variants", () => {
  const bodies = new Map([
    ["file-type-js", { body: "<path/>", width: 16, height: 16 }],
    ["file-type-light-js", { body: "<path-light/>", width: 16, height: 16 }],
    ["file-type-typescript", { body: "<path/>", width: 16, height: 16 }],
  ]);
  const variantInput: VscodeIconMapsInput = {
    fileNames: {},
    fileExtensions: { js: "file_type_light_js.svg", ts: "file_type_typescript.svg" },
    folderNames: {},
    folderNamesOpened: {},
    defaults: { file: "default_file.svg", folder: "default_folder.svg", folderOpened: "default_folder_opened.svg" },
  };

  it("swaps a light-pack icon to the non-light body on dark surfaces", () => {
    const manifest = buildVscodeIconThemeManifest(variantInput, { bodies, preferLightVariants: false });
    expect(resolveFileIconDef(manifest, "app.js")).toBe("file_type_js");
  });

  it("keeps light-pack icons on light surfaces and non-light icons without a light body", () => {
    const manifest = buildVscodeIconThemeManifest(variantInput, { bodies, preferLightVariants: true });
    expect(resolveFileIconDef(manifest, "app.js")).toBe("file_type_light_js");
    // `file_type_typescript` has no light body in the pack — unchanged.
    expect(resolveFileIconDef(manifest, "a.ts")).toBe("file_type_typescript");
  });

  it("never swaps when bodies are absent (registry degrades to package defaults)", () => {
    const manifest = buildVscodeIconThemeManifest(variantInput, { preferLightVariants: false });
    expect(resolveFileIconDef(manifest, "app.js")).toBe("file_type_light_js");
  });

  it("pickVariantIconFile only returns variants whose body exists", () => {
    expect(pickVariantIconFile("file_type_light_js.svg", bodies, false)).toBe("file_type_js.svg");
    expect(pickVariantIconFile("file_type_js.svg", bodies, true)).toBe("file_type_light_js.svg");
    expect(pickVariantIconFile("file_type_typescript.svg", bodies, true)).toBe("file_type_typescript.svg");
    expect(pickVariantIconFile("file_type_js.svg", null, true)).toBe("file_type_js.svg");
  });
});

describe("parseIconThemeContribution", () => {
  it("validates plugin contributions and maps them to svg-renderer manifests", () => {
    const theme = parseIconThemeContribution({
      id: "acme.seti",
      label: "Acme Seti",
      description: "Calm seti",
      file: "_file",
      folder: "_folder",
      folderExpanded: "_folder_open",
      fileNames: { "makefile": "_make" },
      iconDefinitions: { _file: { source: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E" } },
    });
    expect(theme).not.toBeNull();
    expect(theme?.id).toBe("acme.seti");
    expect(theme?.renderer).toBe("svg");
    expect(theme?.source).toBe("plugin");
    expect(theme?.fileNames?.makefile).toBe("_make");
  });

  it("returns null for invalid or unsafe contributions", () => {
    expect(parseIconThemeContribution({ id: "bad id", label: "x", file: "_f", folder: "_d" })).toBeNull();
    expect(
      parseIconThemeContribution({
        id: "ok",
        label: "Ok",
        file: "_f",
        folder: "_d",
        iconDefinitions: { _f: { source: "http://evil.example/x.svg" } },
      }),
    ).toBeNull();
    expect(parseIconThemeContribution(undefined)).toBeNull();
  });
});
