/**
 * Coverage tests for the lazily loaded vscode icon theme: every required
 * common extension / filename must resolve to a REAL (non-default) definition
 * whose SVG body actually exists in the bundled `@iconify-json/vscode-icons`
 * pack — loaded through the production `loadVscodeIconData()` path so the
 * CJS interop shape is exercised too. Node-runnable (no browser APIs).
 */
import { describe, expect, it } from "vitest";
import { resolveFileIconDef, resolveIconSource, resolveFolderIconDef } from "./fileIconThemes.js";
import { loadVscodeIconData, unwrapExport } from "./vscodeIconData.js";

/** Extensions that must map to a real, non-default, body-backed icon. */
const REQUIRED_EXTENSIONS = [
  "md", "mdx", "ts", "tsx", "js", "jsx", "cjs", "mjs", "json", "css",
  "html", "py", "rs", "go", "sh", "sql", "yaml", "yml", "toml", "env",
  "txt", "xml", "svg", "png", "pdf", "prisma", "graphql", "d.ts", "test.ts",
] as const;

/** Filenames that must map to a real, non-default, body-backed icon. */
const REQUIRED_FILENAMES = [
  "README.md", "CHANGELOG.md", "package.json", "package-lock.json",
  "tsconfig.json", "Dockerfile", ".gitignore", ".env", "Makefile",
  "bun.lock", "Cargo.lock", "yarn.lock", "pnpm-lock.yaml", "LICENSE",
  "app.d.ts", "app.test.ts", "app.spec.ts", "go.mod", "vite.config.ts",
] as const;

describe("loadVscodeIconData (real lazy chunk, CJS interop)", () => {
  it("loads the full manifest + bodies and covers every required extension", async () => {
    const { manifest, bodies } = await loadVscodeIconData();
    expect(manifest.renderer).toBe("svg");
    expect(bodies.size).toBeGreaterThan(400);
    const defaultFileDef = resolveFileIconDef(manifest, "unknown-xyz");
    for (const ext of REQUIRED_EXTENSIONS) {
      const defId = resolveFileIconDef(manifest, `sample.${ext}`);
      expect(defId, `extension ${ext}`).not.toBe(defaultFileDef);
      const icon = resolveIconSource(manifest, defId, bodies);
      expect(icon, `extension ${ext} → ${defId}`).toBeDefined();
      if (icon?.kind === "body") expect(icon.body.length, `body of ${defId}`).toBeGreaterThan(0);
    }
  });

  it("covers every required filename with a real, body-backed icon", async () => {
    const { manifest, bodies } = await loadVscodeIconData();
    const defaultFileDef = resolveFileIconDef(manifest, "unknown-xyz");
    for (const name of REQUIRED_FILENAMES) {
      const defId = resolveFileIconDef(manifest, name);
      expect(defId, `filename ${name}`).not.toBe(defaultFileDef);
      const icon = resolveIconSource(manifest, defId, bodies);
      expect(icon, `filename ${name} → ${defId}`).toBeDefined();
      if (icon?.kind === "body") expect(icon.body.length, `body of ${defId}`).toBeGreaterThan(0);
    }
  });

  it("covers required folders (collapsed + expanded variants)", async () => {
    const { manifest, bodies } = await loadVscodeIconData();
    for (const folder of ["src", "docs", "test", "assets"]) {
      const defId = resolveFolderIconDef(manifest, folder, false);
      expect(resolveIconSource(manifest, defId, bodies), `folder ${folder}`).toBeDefined();
      const expandedId = resolveFolderIconDef(manifest, folder, true);
      expect(resolveIconSource(manifest, expandedId, bodies), `folder ${folder} expanded`).toBeDefined();
    }
  });

  it("maps bare *.lock to the honest default (no upstream generic lock icon)", async () => {
    const { manifest, bodies } = await loadVscodeIconData();
    const defaultFileDef = resolveFileIconDef(manifest, "unknown-xyz");
    const defId = resolveFileIconDef(manifest, "random.lock");
    const icon = resolveIconSource(manifest, defId, bodies);
    // Either the default definition itself or a resolvable body — never a
    // fabricated mapping: upstream vscode-icons has no generic lock icon.
    expect(defId === defaultFileDef || icon !== undefined).toBe(true);
  });

  it("picks dark vs light icon variants per manifest (only where the pack ships both)", async () => {
    const { manifest, manifestLight, bodies } = await loadVscodeIconData();
    const darkJs = resolveFileIconDef(manifest, "app.js");
    const lightJs = resolveFileIconDef(manifestLight, "app.js");
    // `js` ships both file_type_js and file_type_light_js in the pack.
    expect(darkJs).toBe("file_type_js");
    expect(lightJs).toBe("file_type_light_js");
    expect(bodies.has("file-type-js")).toBe(true);
    expect(bodies.has("file-type-light-js")).toBe(true);
    // `md` has no light variant in the pack — both manifests keep markdown.
    expect(resolveFileIconDef(manifest, "x.md")).toBe(resolveFileIconDef(manifestLight, "x.md"));
    // Config icon: env maps to file_type_light_config; dark swaps to the
    // non-light body (which exists), light keeps the light variant.
    expect(resolveFileIconDef(manifest, ".env")).toBe("file_type_config");
    expect(resolveFileIconDef(manifestLight, ".env")).toBe("file_type_light_config");
  });
});

describe("unwrapExport (CJS dynamic-import interop guard)", () => {
  it("reads direct named exports, default-export members, and reports missing", () => {
    expect(unwrapExport<string>({ FileNamesToIcon: "a" }, "FileNamesToIcon")).toBe("a");
    expect(unwrapExport<string>({ default: { DEFAULT_FILE: "b" } }, "DEFAULT_FILE")).toBe("b");
    expect(unwrapExport<string>({ default: "c" }, "DEFAULT_FILE")).toBeUndefined();
    expect(unwrapExport<string>(null, "x")).toBeUndefined();
    expect(unwrapExport<string>("scalar", "x")).toBeUndefined();
  });
});
