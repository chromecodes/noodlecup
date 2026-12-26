import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export const DEV_SCRIPTS_MAX_FILE_BYTES = 512 * 1024;
export const COMPOSE_FILE_NAMES = [
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
] as const;
export const MAKEFILE_NAMES = ["Makefile", "makefile", "GNUmakefile"] as const;
export const PACKAGE_LOCKFILES = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
] as const;

export type PackageManagerName = "pnpm" | "npm" | "yarn" | "bun";

export interface PackageScript {
  name: string;
  command: string;
}

export interface MakeTarget {
  name: string;
  description: string | null;
}

export interface DevScriptSuggestion {
  name: string;
  command: string;
  source: "package.json" | "makefile" | "docker-compose";
}

export interface DevScriptsResult {
  rootPath: string;
  available: { packageJson: boolean; makefile: boolean; compose: boolean };
  scripts: PackageScript[];
  makeTargets: MakeTarget[];
  composeServices: string[];
  lockfiles: string[];
  packageManager: PackageManagerName | null;
  suggestions: DevScriptSuggestion[];
  errors: string[];
}

/** Parse `package.json` scripts (returns empty on malformed JSON/scripts). */
export function parsePackageScripts(content: string): PackageScript[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const scripts = (parsed as Record<string, unknown>).scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return [];
  const out: PackageScript[] = [];
  for (const [rawName, rawCommand] of Object.entries(scripts as Record<string, unknown>)) {
    const name = rawName.trim();
    if (!name || typeof rawCommand !== "string" || !rawCommand.trim()) continue;
    if (out.length >= 200) break;
    out.push({ name: name.slice(0, 120), command: rawCommand.trim().slice(0, 2000) });
  }
  return out;
}

/** Parse Makefile target names + preceding `##` descriptions (never executes). */
export function parseMakefileTargets(content: string): MakeTarget[] {
  const out: MakeTarget[] = [];
  const seen = new Set<string>();
  let pendingDescription: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\t+$/, "");
    const trimmed = line.trim();
    if (trimmed.startsWith("##")) {
      pendingDescription = trimmed.slice(2).trim().slice(0, 200) || null;
      continue;
    }
    const targetMatch = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/.exec(line);
    if (targetMatch) {
      const name = targetMatch[1]!;
      if (!seen.has(name) && out.length < 200) {
        seen.add(name);
        out.push({ name, description: pendingDescription });
      }
      pendingDescription = null;
      continue;
    }
    if (trimmed && !trimmed.startsWith("#")) pendingDescription = null;
    if (!trimmed) pendingDescription = null;
  }
  return out;
}

/** Parse top-level service names under `services:` in a Compose YAML file. */
export function parseComposeServiceNames(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const out: string[] = [];
  const seen = new Set<string>();
  let inServices = false;
  let serviceIndent: number | null = null;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (!inServices) {
      if (/^services\s*:\s*(?:#.*)?$/.test(line)) inServices = true;
      continue;
    }
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      // Next top-level key ends the services block.
      break;
    }
    if (serviceIndent === null) serviceIndent = indent;
    if (indent === serviceIndent) {
      const m = /^([A-Za-z0-9_.-]+|'[^']+'|"[^"]+")\s*:\s*(?:#.*)?$/.exec(trimmed);
      if (m) {
        const name = m[1]!.replace(/^['"]|['"]$/g, "");
        if (name && !seen.has(name) && out.length < 200) {
          seen.add(name);
          out.push(name);
        }
      }
    }
  }
  return out;
}

function inferPackageManager(lockfiles: readonly string[]): PackageManagerName | null {
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lockb") || lockfiles.includes("bun.lock")) return "bun";
  if (lockfiles.includes("package-lock.json")) return "npm";
  return null;
}

async function readSmallText(path: string): Promise<string | null> {
  try {
    const st = await stat(path);
    if (!st.isFile() || st.size > DEV_SCRIPTS_MAX_FILE_BYTES) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Read-only project dev script / make target / compose service detection. */
export async function detectDevScripts(rootPath: string): Promise<DevScriptsResult> {
  const root = String(rootPath ?? "").trim();
  const errors: string[] = [];
  const result: DevScriptsResult = {
    rootPath: root,
    available: { packageJson: false, makefile: false, compose: false },
    scripts: [],
    makeTargets: [],
    composeServices: [],
    lockfiles: [],
    packageManager: null,
    suggestions: [],
    errors,
  };
  if (!root) {
    errors.push("project root is not available");
    return result;
  }
  const rootStat = await stat(root).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    errors.push("project root directory not found");
    return result;
  }

  const packagePath = join(root, "package.json");
  if (existsSync(packagePath)) {
    const text = await readSmallText(packagePath);
    if (text === null) {
      errors.push("package.json is too large or unreadable");
    } else {
      try {
        JSON.parse(text);
        result.available.packageJson = true;
        result.scripts = parsePackageScripts(text);
      } catch {
        errors.push("package.json is not valid JSON");
      }
    }
  }

  for (const name of MAKEFILE_NAMES) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    const text = await readSmallText(p);
    if (text === null) {
      errors.push(`${name} is too large or unreadable`);
      break;
    }
    result.available.makefile = true;
    result.makeTargets = parseMakefileTargets(text);
    break;
  }

  for (const name of COMPOSE_FILE_NAMES) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    const text = await readSmallText(p);
    if (text === null) {
      errors.push(`${name} is too large or unreadable`);
      break;
    }
    result.available.compose = true;
    result.composeServices = parseComposeServiceNames(text);
    break;
  }

  result.lockfiles = PACKAGE_LOCKFILES.filter((name) => existsSync(join(root, name)));
  result.packageManager = inferPackageManager(result.lockfiles);

  const pm = result.packageManager ?? "npm";
  for (const script of result.scripts) {
    result.suggestions.push({
      name: script.name,
      command: `${pm} run ${script.name}`,
      source: "package.json",
    });
  }
  for (const target of result.makeTargets) {
    result.suggestions.push({ name: target.name, command: `make ${target.name}`, source: "makefile" });
  }
  for (const service of result.composeServices) {
    result.suggestions.push({
      name: `compose:${service}`,
      command: `docker compose up ${service}`,
      source: "docker-compose",
    });
  }
  return result;
}
