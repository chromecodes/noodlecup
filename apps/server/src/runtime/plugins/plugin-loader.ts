import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Repositories } from "@noodlecup/db";
import type {
  InstallPluginInput,
  InstalledPluginRecord,
  PluginTrustLevel,
} from "@noodlecup/domain";
import {
  parsePluginManifest,
  PluginUiModuleDeclarationSchema,
  PluginUiPanelDeclarationSchema,
  PluginSkillDeclarationSchema,
  PluginMcpServerDeclarationSchema,
  PluginRouteDeclarationSchema,
  type PluginPermission,
  type PluginContext,
  type PluginManifest,
  type PluginMcpServerDeclaration,
  type PluginModule,
  type PluginRouteDeclaration,
  type PluginSkillDeclaration,
  type PluginUiModuleDeclaration,
  type PluginUiPanelDeclaration,
} from "@noodlecup/plugin-sdk";
import type { SecretStore } from "../../secrets/store.js";
import { redactObject, redactSecrets } from "../../security/redact.js";
import { auditLog } from "../../security/audit.js";

export type PluginAuditOutcome = "ok" | "error" | "denied";

export interface PluginLoaderOptions {
  repos: Repositories;
  secretStore?: SecretStore;
  home: string;
  /** Optional audit sink override (defaults to auditLog on repos). */
  audit?: (
    action: string,
    target: { type: string; id: string | null },
    outcome: PluginAuditOutcome,
    meta?: Record<string, unknown>,
  ) => void;
  /** Optional redacted logger for plugin log calls (never secrets). */
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

export class PluginError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PluginError";
  }
}

export interface PluginListEntry extends InstalledPluginRecord {
  active: boolean;
  blocked: boolean;
  blockedReason: "approval_required" | "disabled" | null;
}

export interface PluginContributions {
  modules: PluginUiModuleDeclaration[];
  panels: PluginUiPanelDeclaration[];
  mcpServers: PluginMcpServerDeclaration[];
  skills: PluginSkillDeclaration[];
  routes: PluginRouteDeclaration[];
}

interface RuntimeEntry {
  module: PluginModule | null;
  contributions: PluginContributions;
}

function emptyContributions(): PluginContributions {
  return { modules: [], panels: [], mcpServers: [], skills: [], routes: [] };
}

function isWithin(root: string, candidate: string): boolean {
  const rootAbs = resolve(root);
  const target = resolve(candidate);
  return target === rootAbs || target.startsWith(rootAbs + sep);
}

function safeRelativeJoin(root: string, relativePath: string): string {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    relativePath.includes("\u0000") ||
    relativePath.startsWith("/") ||
    relativePath.split(/[\\/]/).includes("..")
  ) {
    throw new PluginError(400, "unsafe_path", "path must stay inside the plugin directory");
  }
  const target = resolve(root, relativePath);
  if (!isWithin(root, target)) {
    throw new PluginError(400, "unsafe_path", "path escapes plugin directory");
  }
  return target;
}

async function copyDir(src: string, dest: string, skip = new Set([".git", "node_modules"])): Promise<void> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(from, to, skip);
    else if (entry.isFile()) await cp(from, to);
    else if (entry.isSymbolicLink()) {
      // Never copy symlinks that might escape the plugin directory.
      continue;
    }
  }
}

function spawnGitClone(url: string, dest: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolveDone) => {
    const child = spawn("git", ["clone", "--depth=1", "--", url, dest], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* noop */ }
    }, 60_000);
    timer.unref?.();
    const finish = (res: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone(res);
    };
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 20_000) stderr += d.toString("utf8");
    });
    child.on("error", (err) => finish({ ok: false, error: err.message }));
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, error: stderr.trim().slice(0, 500) || `git clone exited with code ${code ?? -1}` });
    });
  });
}

function validateSourceRef(sourceType: string, sourceRef: string): string {
  const ref = sourceRef.trim();
  if (!ref || ref.length > 2048 || ref.includes("\u0000") || /[\r\n]/.test(ref)) {
    throw new PluginError(400, "invalid_source", "invalid plugin source");
  }
  if (sourceType === "git" || sourceType === "marketplace") {
    if (ref.startsWith("-")) throw new PluginError(400, "invalid_source", "plugin source must not start with '-'");
  }
  return ref;
}

async function readManifestFromDir(dir: string): Promise<{ raw: unknown; manifest: PluginManifest }> {
  const candidates = ["plugin.json", "manifest.json"];
  let foundPath: string | null = null;
  for (const name of candidates) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) {
      foundPath = candidate;
      break;
    }
  }
  if (!foundPath) {
    throw new PluginError(400, "manifest_not_found", "plugin directory is missing plugin.json");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(foundPath, "utf8"));
  } catch {
    throw new PluginError(400, "invalid_manifest", "plugin manifest is not valid JSON");
  }
  const parsed = parsePluginManifest(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new PluginError(
      400,
      "invalid_manifest",
      `invalid plugin manifest${first ? `: ${first.path.join(".") || "manifest"} ${first.message}` : ""}`,
    );
  }
  return { raw, manifest: parsed.data };
}

/**
 * Safe-by-default plugin loader. Declarative plugins contribute validated
 * metadata only (zero host JS). Code plugins are staged but blocked until an
 * explicit `approve`; activation dynamically imports the manifest's
 * traversal-safe `entry` with a permission-scoped context.
 */
export class PluginLoader {
  private readonly repos: Repositories;
  private readonly secretStore: SecretStore | undefined;
  private readonly home: string;
  private readonly pluginsRoot: string;
  private readonly auditSink:
    | ((action: string, target: { type: string; id: string | null }, outcome: PluginAuditOutcome, meta?: Record<string, unknown>) => void)
    | undefined;
  private readonly log: ((level: "info" | "warn" | "error", message: string) => void) | undefined;
  private readonly runtime = new Map<string, RuntimeEntry>();

  constructor(opts: PluginLoaderOptions) {
    this.repos = opts.repos;
    this.secretStore = opts.secretStore;
    this.home = opts.home;
    this.pluginsRoot = join(opts.home, "plugins");
    this.auditSink = opts.audit;
    this.log = opts.log;
  }

  private audit(
    action: string,
    pluginId: string,
    outcome: PluginAuditOutcome,
    meta: Record<string, unknown> = {},
  ): void {
    const safeMeta = redactObject(meta) as Record<string, unknown>;
    if (this.auditSink) {
      this.auditSink(action, { type: "plugin", id: pluginId }, outcome, safeMeta);
    } else {
      auditLog(this.repos, "plugin-loader", action, { type: "plugin", id: pluginId }, outcome, safeMeta);
    }
  }

  private enrich(record: InstalledPluginRecord): PluginListEntry {
    const approvedOk = record.trustLevel !== "code" || record.approved;
    const active = record.enabled && approvedOk;
    const blocked = !active;
    const blockedReason: PluginListEntry["blockedReason"] = !record.enabled
      ? "disabled"
      : record.trustLevel === "code" && !record.approved
        ? "approval_required"
        : null;
    return { ...record, active, blocked, blockedReason };
  }

  list(): PluginListEntry[] {
    return this.repos.installedPlugins.list().map((r) => this.enrich(r));
  }

  get(id: string): InstalledPluginRecord | null {
    return this.repos.installedPlugins.get(id);
  }

  getEntry(id: string): PluginListEntry | null {
    const rec = this.repos.installedPlugins.get(id);
    return rec ? this.enrich(rec) : null;
  }

  /** Active runtime contributions (modules/panels/MCP/skills/routes). */
  getContributions(id: string): PluginContributions | null {
    const rec = this.repos.installedPlugins.get(id);
    if (!rec || !this.enrich(rec).active) return null;
    const runtime = this.runtime.get(id);
    if (runtime) return runtime.contributions;
    const manifest = rec.manifest as unknown as PluginManifest;
    return {
      modules: manifest.ui?.modules ?? [],
      panels: manifest.ui?.panels ?? [],
      mcpServers: manifest.mcpServers ?? [],
      skills: manifest.skill ? [manifest.skill] : [],
      routes: [],
    };
  }

  private async stageSource(sourceType: string, sourceRef: string, tempBase: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
    const ref = validateSourceRef(sourceType, sourceRef);
    const isUrl = /^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/i.test(ref);
    if (sourceType === "local") {
      const abs = resolve(ref);
      let st;
      try {
        st = await stat(abs);
      } catch {
        throw new PluginError(400, "source_not_found", "plugin source directory not found");
      }
      if (!st.isDirectory()) throw new PluginError(400, "source_not_directory", "local plugin source must be a directory");
      return { dir: abs, cleanup: async () => {} };
    }
    if (sourceType === "marketplace" && !isUrl) {
      const abs = resolve(ref);
      if (existsSync(abs)) {
        const st = await stat(abs);
        if (st.isDirectory()) return { dir: abs, cleanup: async () => {} };
      }
    }
    // Git clone into an isolated temporary directory under <home>/plugins/.staging.
    const staging = join(tempBase, `.staging-${randomBytes(6).toString("hex")}`);
    await mkdir(tempBase, { recursive: true, mode: 0o700 });
    const res = await spawnGitClone(ref, staging);
    if (!res.ok) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      throw new PluginError(400, "clone_failed", `failed to clone plugin source: ${res.error ?? "unknown error"}`);
    }
    return {
      dir: staging,
      cleanup: async () => {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
      },
    };
  }

  async install(input: InstallPluginInput): Promise<InstalledPluginRecord> {
    const stagingBase = join(this.pluginsRoot, ".staging");
    const staged = await this.stageSource(input.sourceType, input.sourceRef, stagingBase);
    try {
      const { raw, manifest } = await readManifestFromDir(staged.dir);
      const trustLevel: PluginTrustLevel = manifest.trustLevel;
      const targetId = (input.pluginId ?? manifest.id).trim();
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(targetId)) {
        throw new PluginError(400, "invalid_plugin_id", "plugin id is invalid");
      }
      if (targetId !== manifest.id) {
        throw new PluginError(400, "plugin_id_mismatch", "pluginId override must match the manifest id");
      }
      if (this.repos.installedPlugins.get(targetId)) {
        this.audit("plugin.install", targetId, "error", { reason: "already_installed" });
        throw new PluginError(409, "already_installed", "plugin is already installed");
      }
      if (trustLevel === "code") {
        if (!manifest.entry) {
          throw new PluginError(400, "entry_required", "code plugins must declare an entry module");
        }
        const entryPath = safeRelativeJoin(staged.dir, manifest.entry);
        if (!existsSync(entryPath)) {
          throw new PluginError(400, "entry_missing", "code plugin entry module does not exist");
        }
      }
      if (manifest.skill) safeRelativeJoin(staged.dir, manifest.skill.path);

      const installPath = join(this.pluginsRoot, targetId);
      if (!isWithin(this.pluginsRoot, installPath)) {
        throw new PluginError(400, "invalid_plugin_id", "invalid plugin install path");
      }
      await rm(installPath, { recursive: true, force: true });
      await mkdir(this.pluginsRoot, { recursive: true, mode: 0o700 });
      await copyDir(staged.dir, installPath);

      const approved = trustLevel === "declarative";
      const record = this.repos.installedPlugins.create({
        id: targetId,
        name: manifest.name,
        version: manifest.version,
        sourceType: input.sourceType,
        sourceRef: input.sourceRef,
        installPath,
        manifest: raw as Record<string, unknown>,
        trustLevel,
        permissions: [...manifest.permissions],
        enabled: true,
        approved,
      });
      this.audit("plugin.install", record.id, "ok", {
        name: record.name,
        version: record.version,
        sourceType: record.sourceType,
        trustLevel,
        approved,
        permissions: [...record.permissions],
      });
      return record;
    } finally {
      await staged.cleanup().catch(() => {});
    }
  }

  private requireRecord(id: string): InstalledPluginRecord {
    const record = this.repos.installedPlugins.get(id);
    if (!record) throw new PluginError(404, "plugin_not_found", "plugin not found");
    return record;
  }

  private buildContext(record: InstalledPluginRecord): {
    context: PluginContext;
    contributions: PluginContributions;
  } {
    const manifest = record.manifest as unknown as PluginManifest;
    const permissions = new Set<string>(record.permissions);
    const requirePermission = (permission: PluginPermission) => {
      if (!permissions.has(permission)) {
        throw new Error(`plugin ${record.id} lacks permission ${permission}`);
      }
    };
    const contributions = emptyContributions();
    const secretStore = this.secretStore;
    const secretPrefix = `plugin:${record.id}:`;
    const context: PluginContext = {
      plugin: {
        id: record.id,
        name: record.name,
        version: record.version,
        installPath: record.installPath,
        trustLevel: record.trustLevel,
        permissions: record.permissions as PluginPermission[],
      },
      secrets: {
        get: async (ref: string) => {
          if (!secretStore) throw new Error("SecretStore is not available");
          if (typeof ref !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(ref)) {
            throw new Error("invalid secret reference");
          }
          return await secretStore.get(`${secretPrefix}${ref}`);
        },
        set: async (ref: string, value: string) => {
          if (!secretStore) throw new Error("SecretStore is not available");
          if (typeof ref !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(ref)) {
            throw new Error("invalid secret reference");
          }
          if (typeof value !== "string") throw new Error("secret value must be a string");
          await secretStore.set(`${secretPrefix}${ref}`, value);
        },
        delete: async (ref: string) => {
          if (!secretStore) throw new Error("SecretStore is not available");
          if (typeof ref !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(ref)) {
            throw new Error("invalid secret reference");
          }
          await secretStore.delete(`${secretPrefix}${ref}`);
        },
      },
      ui: {
        registerModule: (module) => {
          requirePermission("ui:module");
          const parsed = PluginUiModuleDeclarationSchema.parse(module);
          if (!contributions.modules.some((m) => m.id === parsed.id)) contributions.modules.push(parsed);
        },
        registerPanel: (panel) => {
          requirePermission("ui:panel");
          const parsed = PluginUiPanelDeclarationSchema.parse(panel);
          if (!contributions.panels.some((p) => p.id === parsed.id)) contributions.panels.push(parsed);
        },
      },
      mcp: {
        registerServer: (server) => {
          requirePermission("mcp:register");
          const parsed = PluginMcpServerDeclarationSchema.parse(server);
          if (!contributions.mcpServers.some((s) => s.name === parsed.name)) contributions.mcpServers.push(parsed);
        },
      },
      skills: {
        registerSkill: (skill) => {
          requirePermission("skill:provide");
          const parsed = PluginSkillDeclarationSchema.parse(skill);
          if (!contributions.skills.some((s) => s.path === parsed.path)) contributions.skills.push(parsed);
        },
      },
      routes: {
        registerRoute: (route) => {
          requirePermission("api:routes");
          const parsed = PluginRouteDeclarationSchema.parse(route);
          contributions.routes.push(parsed);
        },
      },
      projectFs: {
        read: async (relativePath: string) => {
          requirePermission("fs:project");
          const target = safeRelativeJoin(record.installPath, relativePath);
          return await readFile(target, "utf8");
        },
        write: async (relativePath: string, content: string) => {
          requirePermission("fs:project");
          if (typeof content !== "string") throw new Error("content must be a string");
          const target = safeRelativeJoin(record.installPath, relativePath);
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, content, { mode: 0o600 });
        },
        list: async (relativePath = ".") => {
          requirePermission("fs:project");
          const target = safeRelativeJoin(record.installPath, relativePath);
          const entries = await readdir(target, { withFileTypes: true });
          return entries.map((e) => e.name).sort();
        },
      },
      audit: (action, metadata) => {
        const safeAction = typeof action === "string" ? action.slice(0, 120) : "event";
        this.audit(`plugin.runtime`, record.id, "ok", {
          action: safeAction,
          ...(metadata && typeof metadata === "object" ? (redactObject(metadata) as Record<string, unknown>) : {}),
        });
      },
      logger: {
        info: (message) => this.log?.("info", redactSecrets(String(message)).slice(0, 500)),
        warn: (message) => this.log?.("warn", redactSecrets(String(message)).slice(0, 500)),
        error: (message) => this.log?.("error", redactSecrets(String(message)).slice(0, 500)),
      },
    };
    // Manifest-declared UI/skill/MCP metadata is visible for declarative plugins
    // without executing any JS; for code plugins the context registrations add
    // to these declarations.
    if (manifest.ui) {
      contributions.modules.push(...(manifest.ui.modules ?? []));
      contributions.panels.push(...(manifest.ui.panels ?? []));
    }
    contributions.mcpServers.push(...(manifest.mcpServers ?? []));
    if (manifest.skill) contributions.skills.push(manifest.skill);
    return { context, contributions };
  }

  /** Activate a plugin's runtime hook. Code plugins require prior approval. */
  async activate(id: string): Promise<InstalledPluginRecord> {
    const record = this.requireRecord(id);
    if (record.trustLevel === "code") {
      if (!record.approved) {
        this.audit("plugin.activate", id, "denied", { reason: "approval_required" });
        throw new PluginError(403, "approval_required", "code plugin requires explicit approval before activation");
      }
      if (!record.enabled) {
        this.audit("plugin.activate", id, "denied", { reason: "disabled" });
        throw new PluginError(403, "disabled", "plugin is disabled");
      }
    }
    if (this.runtime.has(id)) return record;
    const manifest = record.manifest as unknown as PluginManifest;
    const { context, contributions } = this.buildContext(record);
    if (record.trustLevel === "declarative" || !manifest.entry) {
      this.runtime.set(id, { module: null, contributions });
      return record;
    }
    const entryPath = safeRelativeJoin(record.installPath, manifest.entry);
    if (!existsSync(entryPath)) {
      this.audit("plugin.activate", id, "error", { reason: "entry_missing" });
      throw new PluginError(400, "entry_missing", "code plugin entry module does not exist");
    }
    try {
      const imported = (await import(pathToFileURL(entryPath).href)) as {
        activate?: unknown;
        deactivate?: unknown;
        default?: unknown;
      };
      const candidate =
        typeof imported.activate === "function"
          ? imported
          : imported.default && typeof (imported.default as { activate?: unknown }).activate === "function"
            ? (imported.default as { activate: unknown; deactivate?: unknown })
            : null;
      if (!candidate || typeof candidate.activate !== "function") {
        throw new Error("entry module must export activate(context)");
      }
      const mod: PluginModule = {
        activate: candidate.activate as PluginModule["activate"],
        ...(typeof candidate.deactivate === "function"
          ? { deactivate: candidate.deactivate as NonNullable<PluginModule["deactivate"]> }
          : {}),
      };
      await mod.activate(context);
      this.runtime.set(id, { module: mod, contributions });
      this.audit("plugin.activate", id, "ok", { entry: manifest.entry });
      return record;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.audit("plugin.activate", id, "error", { reason: redactSecrets(message).slice(0, 300) });
      throw new PluginError(500, "activation_failed", `plugin activation failed: ${redactSecrets(message).slice(0, 300)}`);
    }
  }

  private async deactivateRuntime(id: string): Promise<void> {
    const runtime = this.runtime.get(id);
    if (!runtime) return;
    this.runtime.delete(id);
    if (runtime.module?.deactivate) {
      try {
        await runtime.module.deactivate();
      } catch {
        /* deactivate failures never crash the host */
      }
    }
  }

  async approve(id: string): Promise<InstalledPluginRecord> {
    const record = this.requireRecord(id);
    const updated = this.repos.installedPlugins.patch(id, { approved: true });
    if (!updated) throw new PluginError(404, "plugin_not_found", "plugin not found");
    this.audit("plugin.approve", id, "ok", { name: record.name, trustLevel: record.trustLevel });
    if (updated.enabled && updated.trustLevel === "code") {
      await this.activate(id);
    }
    return this.repos.installedPlugins.get(id) ?? updated;
  }

  async enable(id: string): Promise<InstalledPluginRecord> {
    const record = this.requireRecord(id);
    const updated = this.repos.installedPlugins.patch(id, { enabled: true });
    if (!updated) throw new PluginError(404, "plugin_not_found", "plugin not found");
    this.audit("plugin.enable", id, "ok", { name: record.name });
    if (updated.trustLevel === "declarative" || updated.approved) {
      await this.activate(id);
    }
    return this.repos.installedPlugins.get(id) ?? updated;
  }

  async disable(id: string): Promise<InstalledPluginRecord> {
    const record = this.requireRecord(id);
    await this.deactivateRuntime(id);
    const updated = this.repos.installedPlugins.patch(id, { enabled: false });
    if (!updated) throw new PluginError(404, "plugin_not_found", "plugin not found");
    this.audit("plugin.disable", id, "ok", { name: record.name });
    return updated;
  }

  /** Remove an installed plugin, deactivating it and deleting its staged copy. */
  async remove(id: string): Promise<boolean> {
    const record = this.repos.installedPlugins.get(id);
    if (!record) return false;
    await this.deactivateRuntime(id);
    const deleted = this.repos.installedPlugins.delete(id);
    if (deleted && isWithin(this.pluginsRoot, record.installPath)) {
      await rm(record.installPath, { recursive: true, force: true }).catch(() => {});
    }
    this.audit("plugin.uninstall", id, deleted ? "ok" : "error", { name: record.name });
    return deleted;
  }

  /**
   * Read the manifest-declared SKILL.md markdown only when the plugin is active
   * and the path stays inside the installed plugin directory.
   */
  async getSkill(id: string): Promise<string | null> {
    const record = this.repos.installedPlugins.get(id);
    if (!record) return null;
    if (!this.enrich(record).active) return null;
    const manifest = record.manifest as unknown as PluginManifest;
    if (!manifest.skill) return null;
    let target: string;
    try {
      target = safeRelativeJoin(record.installPath, manifest.skill.path);
    } catch {
      return null;
    }
    try {
      const st = await stat(target);
      if (!st.isFile() || st.size > 512 * 1024) return null;
      const content = await readFile(target, "utf8");
      return content;
    } catch {
      return null;
    }
  }

  /** Deactivate every runtime plugin (server shutdown). */
  async closeAll(): Promise<void> {
    for (const id of [...this.runtime.keys()]) await this.deactivateRuntime(id);
  }
}

export interface ScaffoldPluginInput {
  id: string;
  name: string;
  description?: string;
  trustLevel?: "declarative" | "code";
}

export function validateScaffoldInput(input: ScaffoldPluginInput): { id: string; name: string; description: string; trustLevel: PlanTrust }{
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id)) {
    throw new PluginError(400, "invalid_plugin_id", "plugin id must match ^[a-z0-9][a-z0-9._-]{1,63}$");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw new PluginError(400, "invalid_plugin_name", "name is required");
  const description =
    typeof input.description === "string" && input.description.trim().length > 0
      ? input.description.trim().slice(0, 500)
      : `${name} Noodlecup plugin`;
  const trustLevel = input.trustLevel === "code" ? "code" : "declarative";
  return { id, name, description, trustLevel };
}

type PlanTrust = PluginTrustLevel;

/** Pure scaffold generator for `plugin_scaffold` MCP tool. */
export function scaffoldPluginFiles(input: ScaffoldPluginInput): Record<string, string> {
  const { id, name, description, trustLevel } = validateScaffoldInput(input);
  const manifest: Record<string, unknown> = {
    id,
    name,
    version: "0.1.0",
    description,
    trustLevel,
    permissions: trustLevel === "code" ? ["skill:provide", "mcp:register"] : ["skill:provide"],
    ...(trustLevel === "code" ? { entry: "index.js" } : {}),
    skill: { path: "SKILL.md", name, description },
    mcpServers: [],
  };
  const skill = `---\nname: ${id}\ndescription: ${description}\n---\n\n# ${name}\n\nUse this playbook for ${name}.\n\n1. Describe when the agent should use this plugin.\n2. Keep instructions short and verifiable.\n3. Never include secrets in prompts, logs, or SQLite.\n`;
  const files: Record<string, string> = {
    "plugin.json": JSON.stringify(manifest, null, 2) + "\n",
    "SKILL.md": skill,
  };
  if (trustLevel === "code") {
    files["index.js"] = `// Noodlecup plugin entry. This code is staged but NOT run until approved.\nexport function activate(context) {\n  context.audit("scaffold.activated");\n}\n\nexport function deactivate() {}\n`;
  }
  return files;
}

/** Write a scaffold under `<rootDir>/<id>/` with strict containment checks. */
export async function scaffoldPluginDirectory(
  rootDir: string,
  input: ScaffoldPluginInput,
): Promise<{ id: string; dir: string; files: string[] }> {
  const { id } = validateScaffoldInput(input);
  const files = scaffoldPluginFiles(input);
  const base = resolve(rootDir);
  const dir = resolve(base, id);
  if (!isWithin(base, dir) || dir === base) {
    throw new PluginError(400, "unsafe_path", "scaffold path escapes working directory");
  }
  if (existsSync(dir)) {
    throw new PluginError(409, "already_exists", `directory already exists: ${id}`);
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [relativePath, content] of Object.entries(files)) {
    const target = resolve(dir, relativePath);
    if (!isWithin(dir, target)) throw new PluginError(400, "unsafe_path", "invalid scaffold file path");
    await writeFile(target, content, { mode: 0o600 });
  }
  return { id, dir, files: Object.keys(files) };
}
