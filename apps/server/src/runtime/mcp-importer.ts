import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { McpImportCandidate, McpImportSource } from "@noodlecup/domain";

/**
 * Safe structural importer for host MCP configs (Claude, Codex, Gemini,
 * OpenCode). Security invariants:
 * - NEVER reads or imports `mcp-auth.json` (auth/token cache).
 * - Literal env/header values are stripped; only KEY NAMES are kept.
 * - Only server name, transport, command, args, URL, env/header key names
 *   and the `alreadyExists` flag are returned.
 */

export const SKIPPED_IMPORT_BASENAMES: readonly string[] = ["mcp-auth.json"];

export interface McpImportScannedFile {
  source: McpImportSource;
  path: string;
  exists: boolean;
  count: number;
}

export interface McpImportPreviewResult {
  candidates: McpImportCandidate[];
  scannedFiles: McpImportScannedFile[];
  skippedFiles: string[];
}

export interface McpImportPreviewOptions {
  home?: string;
  existingNames?: Iterable<string>;
}

function candidate(
  source: McpImportSource,
  nameRaw: string,
  transport: "stdio" | "http",
  fields: {
    command?: string | null;
    args?: readonly unknown[];
    url?: string | null;
    envNames?: Iterable<string>;
    headerNames?: Iterable<string>;
  },
  existingNames: Set<string>,
): McpImportCandidate | null {
  const name = String(nameRaw ?? "").trim().slice(0, 120);
  if (!name) return null;
  const command = typeof fields.command === "string" && fields.command.trim() ? fields.command.trim().slice(0, 1024) : null;
  const url = typeof fields.url === "string" && fields.url.trim() ? fields.url.trim().slice(0, 2048) : null;
  if (transport === "stdio" && !command) return null;
  if (transport === "http" && !url) return null;
  const args = (fields.args ?? [])
    .filter((a): a is string => typeof a === "string")
    .slice(0, 100)
    .map((a) => a.slice(0, 4096));
  const envNameSet = new Set<string>();
  for (const raw of fields.envNames ?? []) {
    const key = String(raw ?? "").trim().slice(0, 128);
    if (key) envNameSet.add(key);
  }
  const headerNameSet = new Set<string>();
  for (const raw of fields.headerNames ?? []) {
    const key = String(raw ?? "").trim().slice(0, 128);
    if (key) headerNameSet.add(key);
  }
  return {
    source,
    name,
    transport,
    command: transport === "stdio" ? command : (command ?? null),
    args,
    url: transport === "http" ? url : (url ?? null),
    envNames: [...envNameSet],
    headerNames: [...headerNameSet],
    alreadyExists: existingNames.has(name),
  };
}

function objectKeys(v: unknown): string[] {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return [];
  return Object.keys(v as Record<string, unknown>).map((k) => k.trim()).filter(Boolean);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parse a JSON-host config's `mcpServers` map (Claude, Gemini, generic). */
export function parseMcpServersJson(
  source: McpImportSource,
  text: string,
  existingNames: Set<string> = new Set(),
): McpImportCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const map = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : source === "opencode" && isRecord(parsed.mcp)
      ? parsed.mcp
      : null;
  if (!map) return [];
  const out: McpImportCandidate[] = [];
  for (const [name, raw] of Object.entries(map)) {
    if (!isRecord(raw)) continue;
    if (source === "opencode") {
      const url =
        typeof raw.url === "string" ? raw.url : typeof raw.httpUrl === "string" ? raw.httpUrl : null;
      const rawCommand = raw.command;
      const argsFromEntry = Array.isArray(raw.args) ? raw.args : [];
      let command: string | null = null;
      let args: unknown[] = argsFromEntry;
      if (Array.isArray(rawCommand)) {
        command = typeof rawCommand[0] === "string" ? rawCommand[0] : null;
        args = [...rawCommand.slice(1), ...argsFromEntry];
      } else if (typeof rawCommand === "string") {
        command = rawCommand;
      }
      const transport = url && (!command || raw.type === "remote") ? "http" : command ? "stdio" : "http";
      const c = candidate(
        "opencode",
        name,
        transport,
        {
          command,
          args,
          url,
          envNames: objectKeys(raw.environment ?? raw.env),
          headerNames: objectKeys(raw.headers),
        },
        existingNames,
      );
      if (c) out.push(c);
      continue;
    }
    const url =
      typeof raw.url === "string"
        ? raw.url
        : typeof raw.httpUrl === "string"
          ? raw.httpUrl
          : typeof raw.serverUrl === "string"
            ? raw.serverUrl
            : null;
    const command = typeof raw.command === "string" ? raw.command : null;
    const transport = url && !command ? "http" : command ? "stdio" : url ? "http" : null;
    if (!transport) continue;
    const c = candidate(
      source,
      name,
      transport,
      {
        command,
        args: Array.isArray(raw.args) ? raw.args : [],
        url,
        envNames: objectKeys(raw.env),
        headerNames: objectKeys(raw.headers),
      },
      existingNames,
    );
    if (c) out.push(c);
  }
  return out;
}

export function parseClaudeConfig(text: string, existingNames: Set<string> = new Set()): McpImportCandidate[] {
  return parseMcpServersJson("claude", text, existingNames);
}

export function parseGeminiConfig(text: string, existingNames: Set<string> = new Set()): McpImportCandidate[] {
  return parseMcpServersJson("gemini", text, existingNames);
}

export function parseOpenCodeConfig(text: string, existingNames: Set<string> = new Set()): McpImportCandidate[] {
  return parseMcpServersJson("opencode", text, existingNames);
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

/** Split on commas that are outside quoted strings and outside nested brackets/braces. */
function splitTopLevel(input: string, sep = ","): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      current += ch;
      if (quote === '"' && escaped) {
        escaped = false;
      } else if (quote === '"' && ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    else if (ch === "]" || ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function splitTomlKeyPath(header: string): string[] {
  const keys: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]!;
    if (quote) {
      if (quote === '"' && escaped) {
        current += ch;
        escaped = false;
      } else if (quote === '"' && ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ".") {
      keys.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  const last = current.trim();
  if (last || keys.length > 0) keys.push(last);
  return keys.filter((k) => k.length > 0);
}

function parseTomlString(raw: string): string | null {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): string[] {
  const s = raw.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return [];
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const out: string[] = [];
  for (const part of splitTopLevel(inner, ",")) {
    const str = parseTomlString(part);
    if (str !== null) out.push(str);
  }
  return out;
}

function isTomlValueBalanced(value: string): boolean {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote) {
      if (quote === '"' && escaped) escaped = false;
      else if (quote === '"' && ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{" || ch === "(") depth += 1;
    else if (ch === "]" || ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
  }
  return depth === 0 && quote === null;
}

/** Extract key NAMES only from a TOML inline table `{ KEY = "value", ... }`. */
function parseInlineTableKeys(raw: string): string[] {
  const s = raw.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return [];
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const keys: string[] = [];
  for (const part of splitTopLevel(inner, ",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const keyRaw = trimmed.slice(0, eq).trim();
    const key = parseTomlString(keyRaw) ?? keyRaw.replace(/^["']|["']$/g, "");
    if (key) keys.push(key);
  }
  return keys;
}

function parseTomlAssignment(line: string): { key: string; value: string } | null {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (quote === '"' && escaped) escaped = false;
      else if (quote === '"' && ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "=") {
      const keyRaw = line.slice(0, i).trim();
      const key = parseTomlString(keyRaw) ?? keyRaw;
      const value = line.slice(i + 1).trim();
      if (!key) return null;
      return { key, value };
    }
  }
  return null;
}

/**
 * Parse Codex `~/.codex/config.toml` `[mcp_servers.<name>]` blocks using a
 * small structural line parser (not a general TOML eval). Secret values in
 * `env` / `http_headers` tables are never emitted; only key names are kept.
 */
export function parseCodexConfig(text: string, existingNames: Set<string> = new Set()): McpImportCandidate[] {
  interface Entry {
    command?: string;
    url?: string;
    args: string[];
    envNames: string[];
    headerNames: string[];
  }
  const entries = new Map<string, Entry>();
  let section:
    | { kind: "server"; name: string }
    | { kind: "env"; name: string }
    | { kind: "headers"; name: string }
    | null = null;

  const ensure = (name: string): Entry => {
    let e = entries.get(name);
    if (!e) {
      e = { args: [], envNames: [], headerNames: [] };
      entries.set(name, e);
    }
    return e;
  };

  const lines = text.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawLine = lines[lineIndex]!;
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      const isArray = line.startsWith("[[");
      const header = line.replace(/^\[+/, "").replace(/\]+$/, "").trim();
      const path = splitTomlKeyPath(header);
      if (isArray) {
        section = null;
        continue;
      }
      if (path[0] === "mcp_servers" && path.length >= 2) {
        const name = path[1]!;
        if (path.length === 2) {
          ensure(name);
          section = { kind: "server", name };
        } else if (path.length === 3 && path[2] === "env") {
          ensure(name);
          section = { kind: "env", name };
        } else if (
          path.length === 3 &&
          (path[2] === "http_headers" || path[2] === "headers")
        ) {
          ensure(name);
          section = { kind: "headers", name };
        } else {
          section = null;
        }
      } else {
        section = null;
      }
      continue;
    }
    if (!section) continue;
    const assignment = parseTomlAssignment(line);
    if (!assignment) continue;
    let assignmentValue = assignment.value;
    while (!isTomlValueBalanced(assignmentValue) && lineIndex + 1 < lines.length) {
      lineIndex += 1;
      const continuation = stripTomlComment(lines[lineIndex]!).trim();
      if (continuation) assignmentValue = `${assignmentValue} ${continuation}`;
    }
    const entry = ensure(section.name);
    if (section.kind === "env") {
      entry.envNames.push(assignment.key);
      continue;
    }
    if (section.kind === "headers") {
      entry.headerNames.push(assignment.key);
      continue;
    }
    if (assignment.key === "command") {
      const s = parseTomlString(assignmentValue);
      if (s) entry.command = s;
    } else if (assignment.key === "url") {
      const s = parseTomlString(assignmentValue);
      if (s) entry.url = s;
    } else if (assignment.key === "args") {
      entry.args.push(...parseTomlStringArray(assignmentValue));
    } else if (assignment.key === "env") {
      entry.envNames.push(...parseInlineTableKeys(assignmentValue));
    } else if (assignment.key === "http_headers" || assignment.key === "headers") {
      entry.headerNames.push(...parseInlineTableKeys(assignmentValue));
    }
  }

  const out: McpImportCandidate[] = [];
  for (const [name, e] of entries) {
    const transport = e.url && !e.command ? "http" : e.command ? "stdio" : e.url ? "http" : null;
    if (!transport) continue;
    const c = candidate(
      "codex",
      name,
      transport,
      {
        command: e.command ?? null,
        args: e.args,
        url: e.url ?? null,
        envNames: e.envNames,
        headerNames: e.headerNames,
      },
      existingNames,
    );
    if (c) out.push(c);
  }
  return out;
}

interface ScanTarget {
  source: McpImportSource;
  relativePath: string;
}

function scanTargets(): ScanTarget[] {
  return [
    { source: "claude", relativePath: ".claude.json" },
    { source: "claude", relativePath: join(".claude", "settings.json") },
    { source: "claude", relativePath: join(".claude", "settings.local.json") },
    { source: "codex", relativePath: join(".codex", "config.toml") },
    { source: "gemini", relativePath: join(".gemini", "settings.json") },
    { source: "opencode", relativePath: join(".config", "opencode", "opencode.json") },
    { source: "opencode", relativePath: ".opencode.json" },
  ];
}

/**
 * Scans host agent configs under `home` (default `~`) and returns structural
 * MCP candidates. `mcp-auth.json` is explicitly skipped and never read.
 */
export function previewMcpImports(opts: McpImportPreviewOptions = {}): McpImportPreviewResult {
  const home = opts.home ?? homedir();
  const existingNames = new Set<string>();
  for (const n of opts.existingNames ?? []) existingNames.add(String(n).trim());
  const candidates: McpImportCandidate[] = [];
  const scannedFiles: McpImportScannedFile[] = [];
  const skippedFiles: string[] = [];
  const seenNames = new Set<string>();

  for (const target of scanTargets()) {
    const fullPath = join(home, target.relativePath);
    if (SKIPPED_IMPORT_BASENAMES.includes(basename(fullPath).toLowerCase())) {
      skippedFiles.push(fullPath);
      continue;
    }
    if (!existsSync(fullPath)) {
      scannedFiles.push({ source: target.source, path: fullPath, exists: false, count: 0 });
      continue;
    }
    let text: string;
    try {
      text = readFileSync(fullPath, "utf8");
    } catch {
      scannedFiles.push({ source: target.source, path: fullPath, exists: true, count: 0 });
      continue;
    }
    let parsed: McpImportCandidate[] = [];
    if (target.source === "claude") parsed = parseClaudeConfig(text, existingNames);
    else if (target.source === "codex") parsed = parseCodexConfig(text, existingNames);
    else if (target.source === "gemini") parsed = parseGeminiConfig(text, existingNames);
    else if (target.source === "opencode") parsed = parseOpenCodeConfig(text, existingNames);
    let count = 0;
    for (const c of parsed) {
      if (seenNames.has(c.name)) continue;
      seenNames.add(c.name);
      candidates.push(c);
      count += 1;
    }
    scannedFiles.push({ source: target.source, path: fullPath, exists: true, count });
  }

  return { candidates, scannedFiles, skippedFiles };
}
