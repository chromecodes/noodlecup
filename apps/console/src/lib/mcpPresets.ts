/**
 * Pure helpers for the Settings → Tools MCP upgrades (Phase T4–T7 blueprint §3.1).
 * React-free and DOM-free: key/value row normalization, allowlist/denylist
 * tool filtering, import-candidate selection, and expose-URL display.
 *
 * Secret hygiene: these helpers only ever touch key NAMES in their return
 * values and never log or echo secret values.
 */

import type { McpExposeStatus, McpImportCandidate, McpPresetRecord } from "./connectionsTypes.js";

// ---------------------------------------------------------------------------
// Key/value rows (secret env vars & HTTP headers)
// ---------------------------------------------------------------------------

/** One editable key/value row from a form. */
export interface KeyValueRow {
  key: string;
  value: string;
}

/** A normalized row: trimmed key, never-blank, value preserved verbatim. */
export interface KeyValueEntry {
  key: string;
  value: string;
}

/**
 * Normalize form rows for submit: trims keys, skips blank keys, and keeps the
 * LAST row when a key repeats (users fixing a typo expect the newest value).
 * Values pass through untouched — they are only ever sent to the server and
 * must never be logged, rendered, or stored client-side.
 */
export function parseKeyValueRows(rows: readonly KeyValueRow[]): KeyValueEntry[] {
  const out: KeyValueEntry[] = [];
  const indexByKey = new Map<string, number>();
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue; // blank keys are skipped silently
    const value = row.value; // verbatim — never trimmed, never logged
    if (indexByKey.has(key)) {
      out[indexByKey.get(key)!] = { key, value }; // last write wins
    } else {
      indexByKey.set(key, out.length);
      out.push({ key, value });
    }
  }
  return out;
}

/**
 * Key names only, for display and for `headerNames`/`envNames` patch bodies.
 * Drops values entirely so nothing secret can leak into UI state.
 */
export function keyValueNames(rows: readonly KeyValueRow[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const row of rows) {
    const key = row.key.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(key);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Per-tool allow / deny filtering
// ---------------------------------------------------------------------------

/** Result of a tool-filter toggle: the pair to send in `PATCH /api/mcp/servers/:id`. */
export interface ToolFilterResult {
  allowedTools: string[] | null;
  deniedTools: string[];
}

/** Effective membership of a tool given the current allow/deny lists. */
export function isToolAllowed(
  allowed: string[] | null,
  denied: readonly string[],
  toolName: string,
): boolean {
  const allowedSet = allowed === null ? null : new Set(allowed);
  if (allowedSet !== null && !allowedSet.has(toolName)) return false;
  return !denied.includes(toolName);
}

/**
 * Pure allowlist/denylist update for one tool toggle.
 *
 * Semantics:
 * - `enabled = true` (allow the tool): removes it from `deniedTools`; when the
 *   server is in allowlist mode (`allowed !== null`) it is added there too.
 * - `enabled = false` (deny the tool): removes it from `allowedTools` in
 *   allowlist mode; in allow-all mode (`allowed === null`) it is appended to
 *   `deniedTools` (the minimal honest representation of "everything except").
 * - Normalization: if enabling tools leaves an allowlist that covers every
 *   known tool with an empty denylist, the pair collapses to `allowed: null`
 *   (allow-all) so the stored state stays minimal and equivalent.
 *
 * `allTools` is the discovered tool-name list for the server (from the last
 * `Test` probe); it drives the allow-all collapse and nothing else.
 */
export function toggleToolFilter(
  allowed: string[] | null,
  denied: readonly string[],
  toolName: string,
  enabled: boolean,
  allTools: readonly string[],
): ToolFilterResult {
  const deniedList = [...denied];
  const removeDenied = deniedList.filter((t) => t !== toolName);

  if (enabled) {
    if (allowed === null) {
      // Allow-all mode: the tool is already allowed; just clear any stale deny.
      return { allowedTools: null, deniedTools: removeDenied };
    }
    const allowedSet = new Set(allowed);
    allowedSet.add(toolName);
    const nextAllowed = [...allowedSet];
    // Collapse an exhaustive allowlist back to "allow all" (equivalent, minimal).
    if (removeDenied.length === 0 && allTools.length > 0 && allTools.every((t) => allowedSet.has(t))) {
      return { allowedTools: null, deniedTools: [] };
    }
    return { allowedTools: nextAllowed, deniedTools: removeDenied };
  }

  // Deny path.
  if (allowed === null) {
    if (deniedList.includes(toolName)) {
      return { allowedTools: null, deniedTools: deniedList };
    }
    return { allowedTools: null, deniedTools: [...deniedList, toolName] };
  }
  return { allowedTools: allowed.filter((t) => t !== toolName), deniedTools: removeDenied };
}

// ---------------------------------------------------------------------------
// Import-from-host candidate selection
// ---------------------------------------------------------------------------

/** Stable dedupe/selection key for an import candidate: `source:name`. */
export function importCandidateKey(candidate: Pick<McpImportCandidate, "source" | "name">): string {
  return `${candidate.source}:${candidate.name}`;
}

/**
 * Structural identity used for dedupe: the same server defined in two host
 * CLIs (e.g. Claude and Codex) collapses to one import candidate.
 */
function candidateIdentity(c: McpImportCandidate): string {
  return [c.name, c.transport, c.command ?? "", c.args.join(" "), c.url ?? ""].join("|");
}

/**
 * Select importable candidates from a preview list:
 * - keeps only candidates whose `source:name` key is in `selectedKeys`
 *   (the checkbox set from the Import dialog),
 * - dedupes structurally identical candidates (first source wins, input order),
 * - excludes `alreadyExists` candidates unless `includeExisting` is set
 *   (the UI never checks them; this is the defensive backstop).
 *
 * Returns candidates in the original preview order.
 */
export function filterImportableCandidates(
  candidates: readonly McpImportCandidate[],
  selectedKeys: ReadonlySet<string> | readonly string[],
  opts: { includeExisting?: boolean } = {},
): McpImportCandidate[] {
  const selected = selectedKeys instanceof Set ? selectedKeys : new Set(selectedKeys);
  const seen = new Set<string>();
  const out: McpImportCandidate[] = [];
  for (const candidate of candidates) {
    if (!selected.has(importCandidateKey(candidate))) continue;
    if (candidate.alreadyExists && !opts.includeExisting) continue;
    const identity = candidateIdentity(candidate);
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push(candidate);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preset category filters (Phase T9 plan D5)
// ---------------------------------------------------------------------------

/** Filter chip ids for the preset browser & Integrations page. */
export type PresetCategoryFilter =
  | "all"
  | "comms-productivity"
  | "storage"
  | "design-payments"
  | "dev"
  | "database"
  | "deploy-infra"
  | "observability";

/** Chip order + labels, rendered verbatim by the dialog and Integrations page. */
export const PRESET_CATEGORY_FILTERS: ReadonlyArray<{ id: PresetCategoryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "comms-productivity", label: "Apps & Comms" },
  { id: "storage", label: "Storage" },
  { id: "design-payments", label: "Design & Payments" },
  { id: "dev", label: "Dev & Docs" },
  { id: "database", label: "Database" },
  { id: "deploy-infra", label: "Deploy & Infra" },
  { id: "observability", label: "Observability" },
];

/**
 * Keyword patterns per chip. Matching is deliberately generous (category,
 * name, and id) so presets from any server build land in the right bucket;
 * unmatched presets still appear under "All" (never hidden).
 */
const CATEGORY_PATTERNS: Record<Exclude<PresetCategoryFilter, "all">, RegExp> = {
  "comms-productivity": /\b(comm|comms|communication|productivity|calendar|notion|obsidian|slack|discord|gmail|email|mail|outlook|jira|linear|asana|airtable|hubspot|workspace|confluence)\b/i,
  storage: /\b(storage|drive|dropbox|box|files)\b/i,
  "design-payments": /\b(design|figma|payment|payments|billing|stripe)\b/i,
  dev: /\b(dev|develop|development|code|coding|git|github|context7|firecrawl|test|testing|debug|lint|build|ci|browser|playwright)\b/i,
  database: /\b(database|databases|db|sql|postgres|postgresql|mysql|sqlite|redis|mongo|mongodb|supabase)\b/i,
  "deploy-infra": /\b(deploy|deployment|infra|infrastructure|kubernetes|k8s|docker|container|containers|cloud|cloudflare|aws|azure|gcp|vercel|netlify|terraform|helm)\b/i,
  observability: /\b(observ|observability|monitor|monitoring|metric|metrics|prometheus|grafana|logging|logs|tracing|traces|sentry|apm|alerting)\b/i,
};

/**
 * Pure category filter for the preset browser: "all" passes everything
 * through; other chips keep presets whose category/name/id matches the
 * bucket's keywords (case-insensitive, word-boundary).
 */
export function filterPresetsByCategory(
  presets: readonly McpPresetRecord[],
  filter: PresetCategoryFilter,
): McpPresetRecord[] {
  if (filter === "all") return [...presets];
  const pattern = CATEGORY_PATTERNS[filter];
  return presets.filter(
    (preset) => pattern.test(preset.category) || pattern.test(preset.name) || pattern.test(preset.id),
  );
}

// ---------------------------------------------------------------------------
// Expose endpoint display
// ---------------------------------------------------------------------------

/**
 * Clean display string for the exposed `/mcp` endpoint: trims whitespace and
 * a trailing slash, and returns an em dash when the server reports no URL
 * (honest placeholder — never a fabricated link).
 */
export function formatMcpExposeUrl(status: Pick<McpExposeStatus, "enabled" | "url">): string {
  const url = (status.url ?? "").trim().replace(/\/+$/, "");
  if (!url) return "—";
  return url;
}
