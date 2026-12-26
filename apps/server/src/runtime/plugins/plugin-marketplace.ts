import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Repositories } from "@noodlecup/db";
import type {
  CreatePluginMarketplaceInput,
  PluginMarketplaceRecord,
  PluginSourceType,
  PluginTrustLevel,
} from "@noodlecup/domain";

export const MARKETPLACE_INDEX_FILES = ["index.json", "plugin-index.json"] as const;
export const MARKETPLACE_INDEX_MAX_BYTES = 1024 * 1024;

export class MarketplaceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MarketplaceError";
  }
}

export interface MarketplaceEntry {
  id: string;
  name: string;
  version: string;
  description: string | null;
  trustLevel: PluginTrustLevel;
  sourceType: PluginSourceType;
  sourceRef: string;
  permissions: string[];
  skillPath: string | null;
}

export type MarketplaceFetch = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface PluginMarketplaceServiceOptions {
  repos: Repositories;
  home?: string;
  fetchFn?: MarketplaceFetch;
  now?: () => number;
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

/**
 * Validate an index location: a local path, `file://` URL, HTTPS URL, or
 * loopback HTTP URL. Anything else (remote plain HTTP, other schemes, control
 * chars) is rejected loudly.
 */
export function validateMarketplaceIndexUrl(
  raw: string,
  opts: { home?: string } = {},
): { kind: "local" | "file" | "http"; localPath?: string; url?: string; display: string } {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new MarketplaceError(400, "invalid_index_url", "indexUrl is invalid");
  }
  if (/^https:\/\//i.test(value)) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new MarketplaceError(400, "invalid_index_url", "indexUrl is not a valid URL");
    }
    if (parsed.username || parsed.password) {
      throw new MarketplaceError(400, "invalid_index_url", "indexUrl must not embed credentials");
    }
    return { kind: "http", url: parsed.toString(), display: parsed.toString() };
  }
  if (/^http:\/\//i.test(value)) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new MarketplaceError(400, "invalid_index_url", "indexUrl is not a valid URL");
    }
    if (!isLoopbackHostname(parsed.hostname)) {
      throw new MarketplaceError(
        400,
        "invalid_index_url",
        "plain HTTP marketplace indexes are only allowed on loopback hosts",
      );
    }
    if (parsed.username || parsed.password) {
      throw new MarketplaceError(400, "invalid_index_url", "indexUrl must not embed credentials");
    }
    return { kind: "http", url: parsed.toString(), display: parsed.toString() };
  }
  if (/^file:\/\//i.test(value)) {
    let localPath: string;
    try {
      localPath = fileURLToPath(value);
    } catch {
      throw new MarketplaceError(400, "invalid_index_url", "file:// indexUrl is invalid");
    }
    if (localPath.includes("\u0000")) {
      throw new MarketplaceError(400, "invalid_index_url", "indexUrl contains an invalid path");
    }
    return { kind: "file", localPath, display: value };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    throw new MarketplaceError(
      400,
      "invalid_index_url",
      "indexUrl must be a local path, file://, https://, or loopback http:// URL",
    );
  }
  const base = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const localPath = value.startsWith("/") ? resolve(value) : resolve(base, value);
  return { kind: "local", localPath, display: value };
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function guessSourceType(raw: string): PluginSourceType {
  return /^(https?:\/\/|git@|ssh:\/\/)|\.git$/i.test(raw) ? "git" : "local";
}

/**
 * Pure index normalizer: accepts a JSON array or `{ plugins: [...] }` and
 * returns only validated entries (malformed rows are skipped, never trusted).
 */
export function loadMarketplaceIndex(raw: unknown): MarketplaceEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as Record<string, unknown>).plugins)
      ? ((raw as Record<string, unknown>).plugins as unknown[])
      : null;
  if (!list) {
    throw new MarketplaceError(
      400,
      "invalid_marketplace_index",
      "marketplace index must be an array or { plugins: [...] }",
    );
  }
  const out: MarketplaceEntry[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 500)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!PLUGIN_ID_RE.test(id) || seen.has(id)) continue;
    const sourceRef = pickString(obj, ["sourceRef", "path", "url", "repo", "source"]);
    if (!sourceRef || sourceRef.includes("\u0000") || /[\r\n]/.test(sourceRef)) continue;
    const explicitSourceType = typeof obj.sourceType === "string" ? obj.sourceType : "";
    const sourceType: PluginSourceType =
      explicitSourceType === "local" || explicitSourceType === "git" || explicitSourceType === "marketplace"
        ? explicitSourceType
        : guessSourceType(sourceRef);
    const explicitTrust = typeof obj.trustLevel === "string" ? obj.trustLevel : "";
    const trustLevel: PluginTrustLevel = explicitTrust === "code" ? "code" : "declarative";
    const name = pickString(obj, ["name"]) ?? id;
    const versionRaw = pickString(obj, ["version"]);
    const version = versionRaw && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(versionRaw) ? versionRaw : "0.0.0";
    const description = pickString(obj, ["description"]);
    const skillRaw = pickString(obj, ["skillPath", "skill"]);
    const skillPath = skillRaw && /^[A-Za-z0-9._/@ -]+$/.test(skillRaw) && !skillRaw.includes("..") ? skillRaw : null;
    const permissions = Array.isArray(obj.permissions)
      ? obj.permissions.filter((p): p is string => typeof p === "string").slice(0, 16)
      : [];
    seen.add(id);
    out.push({
      id,
      name: name.slice(0, 120),
      version,
      description: description ? description.slice(0, 2000) : null,
      trustLevel,
      sourceType,
      sourceRef: sourceRef.slice(0, 2048),
      permissions,
      skillPath,
    });
  }
  return out;
}

async function readIndexFile(filePath: string): Promise<unknown> {
  const st = await stat(filePath).catch(() => null);
  if (!st || !st.isFile()) {
    throw new MarketplaceError(404, "index_not_found", "marketplace index file not found");
  }
  if (st.size > MARKETPLACE_INDEX_MAX_BYTES) {
    throw new MarketplaceError(413, "index_too_large", "marketplace index exceeds 1 MB");
  }
  const text = await readFile(filePath, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new MarketplaceError(400, "invalid_marketplace_index", "marketplace index is not valid JSON");
  }
}

async function resolveLocalIndexPath(localPath: string): Promise<string> {
  const st = await stat(localPath).catch(() => null);
  if (!st) {
    throw new MarketplaceError(404, "index_not_found", "marketplace directory or index not found");
  }
  if (st.isFile()) return localPath;
  if (!st.isDirectory()) {
    throw new MarketplaceError(404, "index_not_found", "marketplace index not found");
  }
  for (const name of MARKETPLACE_INDEX_FILES) {
    const candidate = join(localPath, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new MarketplaceError(
    404,
    "index_not_found",
    `marketplace directory is missing ${MARKETPLACE_INDEX_FILES.join(" or ")}`,
  );
}

/**
 * Marketplace index registry + sync. Indexes are fetched/read into validated
 * metadata entries only — nothing is installed or executed by `sync`.
 */
export class PluginMarketplaceService {
  private readonly repos: Repositories;
  private readonly home: string;
  private readonly fetchFn: MarketplaceFetch;
  private readonly now: () => number;

  constructor(opts: PluginMarketplaceServiceOptions) {
    this.repos = opts.repos;
    this.home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init as RequestInit));
    this.now = opts.now ?? (() => Date.now());
  }

  list(): PluginMarketplaceRecord[] {
    return this.repos.pluginMarketplaces.list();
  }

  get(id: string): PluginMarketplaceRecord | null {
    return this.repos.pluginMarketplaces.get(id);
  }

  add(input: CreatePluginMarketplaceInput): PluginMarketplaceRecord {
    const validated = validateMarketplaceIndexUrl(input.indexUrl, { home: this.home });
    const existing = this.repos.pluginMarketplaces.getByIndexUrl(validated.display);
    if (existing) {
      throw new MarketplaceError(409, "already_registered", "marketplace index is already registered");
    }
    let fallbackName = validated.display;
    try {
      const parsed = new URL(validated.display);
      fallbackName = parsed.hostname + parsed.pathname;
    } catch {
      fallbackName = validated.display.split("/").filter(Boolean).pop() ?? validated.display;
    }
    const name = input.name?.trim() || fallbackName.slice(0, 120) || "marketplace";
    return this.repos.pluginMarketplaces.create({ name, indexUrl: validated.display });
  }

  remove(id: string): boolean {
    return this.repos.pluginMarketplaces.delete(id);
  }

  async sync(
    id: string,
  ): Promise<{ marketplace: PluginMarketplaceRecord; entries: MarketplaceEntry[]; count: number }> {
    const marketplace = this.repos.pluginMarketplaces.get(id);
    if (!marketplace) {
      throw new MarketplaceError(404, "marketplace_not_found", "plugin marketplace not found");
    }
    const validated = validateMarketplaceIndexUrl(marketplace.indexUrl, { home: this.home });
    let raw: unknown;
    if (validated.kind === "http" && validated.url) {
      let res: { ok: boolean; status: number; text(): Promise<string> };
      try {
        res = await this.fetchFn(validated.url, {
          signal: AbortSignal.timeout(10_000),
          headers: { accept: "application/json" },
        });
      } catch (e) {
        throw new MarketplaceError(
          502,
          "index_fetch_failed",
          `failed to fetch marketplace index: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      if (!res.ok) {
        throw new MarketplaceError(502, "index_fetch_failed", `marketplace index returned HTTP ${res.status}`);
      }
      const text = await res.text();
      if (text.length > MARKETPLACE_INDEX_MAX_BYTES) {
        throw new MarketplaceError(413, "index_too_large", "marketplace index exceeds 1 MB");
      }
      try {
        raw = JSON.parse(text);
      } catch {
        throw new MarketplaceError(400, "invalid_marketplace_index", "marketplace index is not valid JSON");
      }
    } else {
      const file = await resolveLocalIndexPath(validated.localPath ?? resolve(this.home, marketplace.indexUrl));
      raw = await readIndexFile(file);
    }
    const entries = loadMarketplaceIndex(raw);
    const updated = this.repos.pluginMarketplaces.markSynced(id, this.now());
    if (!updated) {
      throw new MarketplaceError(404, "marketplace_not_found", "plugin marketplace not found");
    }
    return { marketplace: updated, entries, count: entries.length };
  }
}
