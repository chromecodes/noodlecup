import { z } from "zod";

/**
 * @noodlecup/plugin-sdk — pure, dependency-light plugin contract.
 *
 * Plugins are declaration-first. A `declarative` plugin contributes only
 * validated metadata (SKILL.md, MCP server declarations, UI metadata) and
 * never executes host JavaScript. A `code` plugin declares the same manifest
 * plus an entry module, and is never run until the user explicitly approves it.
 *
 * Permission names are an explicit allowlist; unknown permissions fail
 * manifest validation. Secrets are referenced by name/ref only — manifest
 * values are never secret material.
 */

export const PLUGIN_PERMISSIONS = [
  "ui:module",
  "ui:panel",
  "mcp:register",
  "skill:provide",
  "api:routes",
  "fs:project",
] as const;

export const PluginPermissionSchema = z.enum(PLUGIN_PERMISSIONS);
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

export const PluginTrustLevelSchema = z.enum(["declarative", "code"]);
export type PluginTrustLevel = z.infer<typeof PluginTrustLevelSchema>;

/** Relative path that may not escape the plugin directory. */
const RELATIVE_SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/@ -]+$/;

export const PluginRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(RELATIVE_SAFE_PATH, "path must be relative and stay inside the plugin directory");

export const PluginSkillDeclarationSchema = z.object({
  /** Path to the SKILL.md inside the plugin directory. */
  path: PluginRelativePathSchema.default("SKILL.md"),
  /** Optional display name (defaults to the manifest name). */
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(2000).optional(),
});
export type PluginSkillDeclaration = z.infer<typeof PluginSkillDeclarationSchema>;

export const PluginMcpTransportSchema = z.enum(["stdio", "http"]);

export const PluginMcpServerDeclarationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  transport: PluginMcpTransportSchema,
  command: z.string().trim().min(1).max(1024).nullable().optional(),
  args: z.array(z.string().max(4096)).max(100).optional(),
  url: z.string().trim().min(1).max(2048).nullable().optional(),
  envNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  headerNames: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
});
export type PluginMcpServerDeclaration = z.infer<typeof PluginMcpServerDeclarationSchema>;

export const PluginUiModuleDeclarationSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(64).optional(),
});
export type PluginUiModuleDeclaration = z.infer<typeof PluginUiModuleDeclarationSchema>;

export const PluginUiPanelDeclarationSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  moduleId: z.string().trim().min(1).max(64).optional(),
});
export type PluginUiPanelDeclaration = z.infer<typeof PluginUiPanelDeclarationSchema>;

export const PluginUiDeclarationSchema = z.object({
  modules: z.array(PluginUiModuleDeclarationSchema).max(32).default([]),
  panels: z.array(PluginUiPanelDeclarationSchema).max(32).default([]),
});
export type PluginUiDeclaration = z.infer<typeof PluginUiDeclarationSchema>;

// ---- Icon theme contribution (VS Code-compatible, additive) ----

/**
 * Safe icon source: either an offline SVG data URI (self-contained, rendered
 * as a static `<img>` so embedded script/style can never execute) or a
 * `bundle:<collection>:<icon>` reference into host-bundled icon packs.
 * Everything else — `javascript:`, remote `http(s)`, `file:` — is rejected.
 */
const ICON_SOURCE_PATTERN =
  /^(?:data:image\/svg\+xml[;,][A-Za-z0-9+/=!?~*'();,:@&=$_.\-#%\s]{0,16383}|bundle:[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)+)$/i;

/** Definition id used by lookup maps and the `file`/`folder` defaults (VS Code style: `_file`). */
const ICON_DEFINITION_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

/** Record schema with a bounded entry count (Zod 4 records have no `.max`). */
function boundedRecord<V extends z.ZodType>(key: z.ZodString, value: V, max: number) {
  return z.record(key, value).refine((map) => Object.keys(map).length <= max, `at most ${max} entries`);
}

const IconDefinitionSchema = z.object({
  /** Safe SVG data URI or `bundle:` reference (see {@link ICON_SOURCE_PATTERN}). */
  source: z.string().trim().max(16640).regex(ICON_SOURCE_PATTERN, "icon source must be an SVG data URI or a bundle:<collection>:<icon> reference"),
});
export type IconDefinition = z.infer<typeof IconDefinitionSchema>;

/** True when `source` is a safe inline SVG data URI or `bundle:` reference. */
export function isSafeIconSource(source: string): boolean {
  return ICON_SOURCE_PATTERN.test(source);
}

/** One VS Code-compatible icon theme contributed by a plugin. */
export const IconThemeContributionSchema = z.object({
  /** Unique theme id (namespaced slugs like `acme.seti` avoid collisions). */
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/, "invalid icon theme id"),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  source: z.enum(["builtin", "plugin"]).default("plugin"),
  /** Default file icon definition id (VS Code `file`). */
  file: z.string().trim().max(64).regex(ICON_DEFINITION_ID),
  /** Default (collapsed) folder icon definition id (VS Code `folder`). */
  folder: z.string().trim().max(64).regex(ICON_DEFINITION_ID),
  /** Default expanded folder icon definition id (VS Code `folderExpanded`). */
  folderExpanded: z.string().trim().max(64).regex(ICON_DEFINITION_ID).optional(),
  /** Exact file basename → definition id (e.g. `package.json`, `Dockerfile`). */
  fileNames: boundedRecord(z.string().trim().min(1).max(255), z.string().trim().max(64).regex(ICON_DEFINITION_ID), 2048).optional(),
  /** File extension (without dot, longest-suffix wins) → definition id. */
  fileExtensions: boundedRecord(z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/), z.string().trim().max(64).regex(ICON_DEFINITION_ID), 2048).optional(),
  /** Folder basename → definition id (collapsed state). */
  folderNames: boundedRecord(z.string().trim().min(1).max(255), z.string().trim().max(64).regex(ICON_DEFINITION_ID), 2048).optional(),
  /** Folder basename → definition id (expanded state; falls back to `folderNames`). */
  folderNamesExpanded: boundedRecord(z.string().trim().min(1).max(255), z.string().trim().max(64).regex(ICON_DEFINITION_ID), 2048).optional(),
  /** Definition id → safe SVG source. */
  iconDefinitions: boundedRecord(z.string().trim().max(64).regex(ICON_DEFINITION_ID), IconDefinitionSchema, 4096).optional(),
});
export type IconThemeContribution = z.infer<typeof IconThemeContributionSchema>;

/** Optional declarative contributions beyond ui/mcp/skill. */
export const PluginContributesSchema = z.object({
  iconThemes: z.array(IconThemeContributionSchema).max(8).default([]),
});
export type PluginContributes = z.infer<typeof PluginContributesSchema>;

export const PluginManifestSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "invalid plugin id"),
  name: z.string().trim().min(1).max(120),
  version: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/, "version must be semver-like x.y.z"),
  description: z.string().trim().max(2000).optional(),
  author: z.string().trim().max(120).optional(),
  trustLevel: PluginTrustLevelSchema.default("declarative"),
  permissions: z.array(PluginPermissionSchema).max(16).default([]),
  /** Host JavaScript entry, required for code plugins (never executed unapproved). */
  entry: PluginRelativePathSchema.optional(),
  skill: PluginSkillDeclarationSchema.optional(),
  mcpServers: z.array(PluginMcpServerDeclarationSchema).max(20).default([]),
  ui: PluginUiDeclarationSchema.optional(),
  /** Optional declarative contributions (icon themes, …) — additive. */
  contributes: PluginContributesSchema.optional(),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** Normalize + validate a raw manifest; returns Zod issues on failure. */
export function parsePluginManifest(raw: unknown) {
  return PluginManifestSchema.safeParse(raw);
}

/** True when the manifest declares the given explicit permission. */
export function hasPluginPermission(
  manifest: Pick<PluginManifest, "permissions">,
  permission: PluginPermission,
): boolean {
  return manifest.permissions.includes(permission);
}

// ---- Pure runtime context types (implemented by the host server) ----

export interface PluginIdentity {
  id: string;
  name: string;
  version: string;
  installPath: string;
  trustLevel: PluginTrustLevel;
  permissions: readonly PluginPermission[];
}

/** Secret values are never logged or persisted in plaintext by the host. */
export interface PluginSecretsContext {
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

export interface PluginUiContext {
  registerModule(module: PluginUiModuleDeclaration): void;
  registerPanel(panel: PluginUiPanelDeclaration): void;
}

export interface PluginMcpContext {
  registerServer(server: PluginMcpServerDeclaration): void;
}

export interface PluginSkillContext {
  registerSkill(skill: PluginSkillDeclaration): void;
}

/** Declarative route metadata only; the host owns actual HTTP handlers. */
export const PluginRouteDeclarationSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .regex(/^\/[A-Za-z0-9._:/\-]*$/, "route path must start with / and contain safe characters"),
  description: z.string().trim().max(500).optional(),
});
export type PluginRouteDeclaration = z.infer<typeof PluginRouteDeclarationSchema>;

export interface PluginRoutesContext {
  registerRoute(route: PluginRouteDeclaration): void;
}

export interface PluginProjectFsContext {
  read(relativePath: string): Promise<string>;
  write(relativePath: string, content: string): Promise<void>;
  list(relativePath?: string): Promise<string[]>;
}

export interface PluginLoggerContext {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** The only object handed to a code plugin's activation hook. */
export interface PluginContext {
  plugin: PluginIdentity;
  secrets: PluginSecretsContext;
  ui: PluginUiContext;
  mcp: PluginMcpContext;
  skills: PluginSkillContext;
  routes: PluginRoutesContext;
  projectFs: PluginProjectFsContext;
  audit(action: string, metadata?: Record<string, unknown>): void;
  logger: PluginLoggerContext;
}

export interface PluginModule {
  activate(context: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
