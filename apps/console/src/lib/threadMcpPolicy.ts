/**
 * Pure helpers for per-thread MCP tool overrides (Phase T9 plan §3 T9.5).
 *
 * Policy resolution mirrors the backend's `resolveEffectiveMcpPolicy`:
 * `global → project → thread` — the most specific defined level wins. The
 * thread level exists ONLY when a `thread_mcp_overrides` row exists for the
 * server; otherwise the thread transparently inherits.
 *
 * Zero duplication: the allow/deny chip semantics are exactly
 * `toggleToolFilter` / `isToolAllowed` from `mcpPresets.ts` (re-exported here
 * so the overrides popover has one import point).
 */

import {
  isToolAllowed,
  toggleToolFilter,
  type ToolFilterResult,
} from "./mcpPresets.js";
import type { ThreadMcpOverrideRow } from "./phaseT9Types.js";

// Re-exported for the overrides UI (single import point, zero duplication).
export { isToolAllowed, toggleToolFilter };
export type { ToolFilterResult };

/** A server-level tool filter (same shape as the MCP server record fields). */
export interface McpToolFilter {
  /** `null` = allow-all (minus denies); array = explicit allowlist. */
  allowedTools: string[] | null;
  deniedTools: string[];
}

/** Where an effective policy came from. */
export type McpPolicySource = "global" | "project" | "thread" | "default";

/** The three inheritance levels; any level may be absent (undefined/null). */
export interface McpPolicyLevels {
  global?: McpToolFilter | null;
  project?: McpToolFilter | null;
  /** Present only when a thread override row exists for this server. */
  thread?: McpToolFilter | null;
}

export interface EffectiveMcpPolicy {
  /** The filter actually in force. */
  effective: McpToolFilter;
  /** Which level supplied it. */
  source: McpPolicySource;
  /** True when a thread override row exists (even if it just says "inherit"). */
  overridden: boolean;
}

/** The honest default: everything allowed, nothing denied. */
export const DEFAULT_TOOL_FILTER: McpToolFilter = { allowedTools: null, deniedTools: [] };

function normalizeFilter(filter: McpToolFilter | null | undefined): McpToolFilter | null {
  if (!filter) return null;
  return {
    allowedTools: Array.isArray(filter.allowedTools) ? [...filter.allowedTools] : null,
    deniedTools: Array.isArray(filter.deniedTools) ? [...filter.deniedTools] : [],
  };
}

/**
 * Resolve the effective tool filter for one server across the three
 * inheritance levels. Most specific defined level wins:
 * thread override → project → global → default (allow-all).
 */
export function resolveEffectiveMcpPolicy(levels: McpPolicyLevels): EffectiveMcpPolicy {
  const thread = normalizeFilter(levels.thread);
  if (thread) return { effective: thread, source: "thread", overridden: true };
  const project = normalizeFilter(levels.project);
  if (project) return { effective: project, source: "project", overridden: false };
  const global = normalizeFilter(levels.global);
  if (global) return { effective: global, source: "global", overridden: false };
  return { effective: { ...DEFAULT_TOOL_FILTER }, source: "default", overridden: false };
}

/**
 * How one override row displays against the inherited state:
 * - `inherited` — no row, or a row that changes nothing (enabled null +
 *   empty deny list + no allowlist).
 * - `on` / `off` — forced server state.
 * - `custom` — tool allow/deny edits without a forced on/off state.
 */
export function describeOverrideState(
  row: ThreadMcpOverrideRow | null | undefined,
  inherited: McpToolFilter = DEFAULT_TOOL_FILTER,
): "inherited" | "on" | "off" | "custom" {
  if (!row) return "inherited";
  if (row.enabled === true) return "on";
  if (row.enabled === false) return "off";
  const allowedDiffers =
    row.allowedTools !== null !== (inherited.allowedTools !== null) ||
    (row.allowedTools !== null &&
      inherited.allowedTools !== null &&
      (row.allowedTools.length !== inherited.allowedTools.length ||
        row.allowedTools.some((t) => !inherited.allowedTools!.includes(t))));
  const deniedDiffers =
    row.deniedTools.length !== inherited.deniedTools.length ||
    row.deniedTools.some((t) => !inherited.deniedTools.includes(t));
  if (allowedDiffers || deniedDiffers) return "custom";
  return "inherited";
}

/** Count rows that actually change behaviour (badge + honest summaries). */
export function countActiveOverrides(rows: readonly ThreadMcpOverrideRow[]): number {
  return rows.filter((row) => describeOverrideState(row) !== "inherited").length;
}

/**
 * Build the override row's effective filter starting from the inherited
 * policy (used when rendering chips for a row that only tweaks tools).
 */
export function effectiveFilterForRow(
  row: ThreadMcpOverrideRow | null | undefined,
  inherited: McpToolFilter,
): McpToolFilter {
  if (!row) return { ...inherited, deniedTools: [...inherited.deniedTools] };
  return {
    allowedTools: row.allowedTools === null ? null : [...row.allowedTools],
    deniedTools: [...row.deniedTools],
  };
}

/**
 * Toggle one tool for an override row, reusing `toggleToolFilter` semantics
 * exactly. `allTools` is the discovered tool list (empty when unknown — the
 * allow-all collapse then never fires, which is the honest behaviour).
 */
export function toggleOverrideTool(
  current: McpToolFilter,
  toolName: string,
  enabled: boolean,
  allTools: readonly string[] = [],
): ToolFilterResult {
  return toggleToolFilter(current.allowedTools, current.deniedTools, toolName, enabled, allTools);
}

/**
 * Tool names shown as chips for one server: the explicit allowlist (when in
 * allowlist mode) plus every denied tool, deduped, deny-list order kept last.
 */
export function chipToolNames(filter: McpToolFilter): { name: string; denied: boolean }[] {
  const out: { name: string; denied: boolean }[] = [];
  const seen = new Set<string>();
  if (filter.allowedTools !== null) {
    for (const name of filter.allowedTools) {
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, denied: false });
    }
  }
  for (const name of filter.deniedTools) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, denied: true });
  }
  return out;
}