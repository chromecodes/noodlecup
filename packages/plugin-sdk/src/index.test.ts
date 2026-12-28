import { describe, expect, it } from "vitest";
import {
  IconThemeContributionSchema,
  PLUGIN_PERMISSIONS,
  PluginManifestSchema,
  hasPluginPermission,
  parsePluginManifest,
} from "./index.js";

describe("@noodlecup/plugin-sdk manifest", () => {
  it("accepts a declarative manifest with defaults and explicit permissions", () => {
    const parsed = parsePluginManifest({
      id: "notes-helper",
      name: "Notes Helper",
      version: "1.2.3",
      description: "Adds notes helpers",
      trustLevel: "declarative",
      permissions: ["skill:provide", "mcp:register"],
      skill: { path: "SKILL.md" },
      mcpServers: [
        { name: "notes", transport: "http", url: "https://example.test/mcp", headerNames: ["Authorization"] },
      ],
      ui: { modules: [{ id: "notes", title: "Notes" }] },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.trustLevel).toBe("declarative");
    expect(parsed.data.ui?.modules).toHaveLength(1);
    expect(parsed.data.ui?.panels).toEqual([]);
    expect(hasPluginPermission(parsed.data, "skill:provide")).toBe(true);
    expect(hasPluginPermission(parsed.data, "fs:project")).toBe(false);
  });

  it("rejects unknown permissions, bad ids, non-semver versions, and traversal paths", () => {
    expect(
      parsePluginManifest({
        id: "Bad ID!",
        name: "Bad",
        version: "1.0.0",
        permissions: ["shell:exec"],
      }).success,
    ).toBe(false);
    expect(PluginManifestSchema.safeParse({ id: "ok-id", name: "Ok", version: "v1" }).success).toBe(false);
    expect(
      parsePluginManifest({
        id: "ok-id",
        name: "Ok",
        version: "1.0.0",
        skill: { path: "../../etc/passwd" },
      }).success,
    ).toBe(false);
  });

  it("limits permissions to the documented allowlist", () => {
    expect([...PLUGIN_PERMISSIONS]).toEqual([
      "ui:module",
      "ui:panel",
      "mcp:register",
      "skill:provide",
      "api:routes",
      "fs:project",
    ]);
  });
});

describe("@noodlecup/plugin-sdk icon theme contribution", () => {
  const validTheme = {
    id: "acme.seti",
    label: "Acme Seti",
    description: "A calm Seti-style theme",
    file: "_file",
    folder: "_folder",
    folderExpanded: "_folder_open",
    fileNames: { "package.json": "_npm" },
    fileExtensions: { ts: "_ts", "d.ts": "_dts" },
    folderNames: { src: "_src" },
    folderNamesExpanded: { src: "_src_open" },
    iconDefinitions: {
      _file: { source: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E" },
      _folder: { source: "bundle:vscode-icons:default-folder" },
    },
  };

  it("accepts a valid VS Code-compatible contribution and validates manifest placement", () => {
    const parsed = IconThemeContributionSchema.safeParse(validTheme);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.source).toBe("plugin");
    expect(parsed.data.fileNames?.["package.json"]).toBe("_npm");

    const manifest = parsePluginManifest({
      id: "acme-icons",
      name: "Acme Icons",
      version: "1.0.0",
      contributes: { iconThemes: [validTheme] },
    });
    expect(manifest.success).toBe(true);
    if (!manifest.success) return;
    expect(manifest.data.contributes?.iconThemes).toHaveLength(1);
  });

  it("keeps manifests without contributions valid (backwards compatible)", () => {
    const parsed = parsePluginManifest({ id: "plain", name: "Plain", version: "0.1.0" });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.contributes).toBeUndefined();
  });

  it("rejects unsafe icon sources, bad ids, and malformed lookups", () => {
    const broken = (iconDefinitions: unknown) =>
      IconThemeContributionSchema.safeParse({
        ...validTheme,
        iconDefinitions: {
          _file: { source: "data:image/svg+xml,x" },
          ...(iconDefinitions as Record<string, unknown>),
        },
      });
    expect(broken({ _evil: { source: "javascript:alert(1)" } }).success).toBe(false);
    expect(broken({ _evil: { source: "https://cdn.example.com/icon.svg" } }).success).toBe(false);
    expect(broken({ _evil: { source: "http://cdn.example.com/icon.svg" } }).success).toBe(false);
    expect(broken({ _evil: { source: "file:///etc/passwd.svg" } }).success).toBe(false);
    expect(broken({ _evil: { source: "data:text/html;base64,PHNjcmlwdD4=" } }).success).toBe(false);

    expect(IconThemeContributionSchema.safeParse({ ...validTheme, id: "Bad Id!" }).success).toBe(false);
    expect(IconThemeContributionSchema.safeParse({ ...validTheme, file: "_bad id" }).success).toBe(false);
    expect(IconThemeContributionSchema.safeParse({ ...validTheme, fileExtensions: { "": "_x" } }).success).toBe(false);
    expect(IconThemeContributionSchema.safeParse({ ...validTheme, label: "" }).success).toBe(false);
  });

  it("accepts safe bundled refs and rejects bundle refs without an icon name", () => {
    expect(
      IconThemeContributionSchema.safeParse({
        ...validTheme,
        iconDefinitions: { _folder: { source: "bundle:vscode-icons:default-folder" } },
      }).success,
    ).toBe(true);
    expect(
      IconThemeContributionSchema.safeParse({
        ...validTheme,
        iconDefinitions: { _folder: { source: "bundle:only-collection" } },
      }).success,
    ).toBe(false);
  });
});
