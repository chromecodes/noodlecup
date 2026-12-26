import { describe, expect, it } from "vitest";
import {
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
