/**
 * MCP Tool Context-Budget Profiles (webhooks-tool-profiles-and-ui-debug
 * blueprint §2). Pure, dependency-free, data-driven.
 *
 * Keeps LLM tool contexts lean as Noodlecup grows past 75–80+ built-in tools:
 * a thread picks a profile (minimal / frontend / backend_infra / full) and the
 * MCP gateway registers only the matching tool schemas.
 *
 * Honesty rules:
 * - Every explicit tool name below is verified against the real built-in MCP
 *   servers (`packages/browser/src/mcp-server.ts`, `devtools-mcp-server.ts`,
 *   `orchestration/mcp-server.ts`) — `tool-profiles.test.ts` cross-checks the
 *   names against the console's verified `BUILTIN_TOOL_CATALOG`, so zero
 *   invented names and zero drift.
 * - Token counts are HONEST APPROXIMATIONS (`Math.ceil(chars / 4)`), surfaced
 *   with a `~` prefix via {@link formatTokenEstimate} — never claimed as exact
 *   tokenizer output.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ToolProfileId = "minimal" | "frontend" | "backend_infra" | "full";

export const TOOL_PROFILE_IDS: readonly ToolProfileId[] = ["minimal", "frontend", "backend_infra", "full"];

export interface ToolProfileDef {
  id: ToolProfileId;
  label: string;
  description: string;
  /** Built-in MCP servers included wholesale. */
  servers: readonly string[];
  /** Explicit tool names included beyond `servers` (verified names only). */
  tools: readonly string[];
}

/**
 * Minimal shape a tool must expose for profile filtering/estimation. Live MCP
 * tool lists carry more fields — they pass straight through.
 */
export interface ProfileToolLike {
  name: string;
  /** Owning MCP server id (e.g. `browser`); enables whole-server inclusion. */
  server?: string;
  description?: string;
  inputSchema?: unknown;
}

/** Explicit include/exclude overrides on top of a profile. */
export interface ToolProfileOverrides {
  include?: readonly string[];
  exclude?: readonly string[];
}

export interface ToolProfileSummary {
  id: ToolProfileId;
  label: string;
  description: string;
  /** Tools enabled under this profile. */
  count: number;
  /** Tools in the incoming list (the `full` baseline). */
  total: number;
  /** Approximate prompt tokens for the enabled tool schemas (`~` estimate). */
  estTokens: number;
  /** Approximate prompt tokens with every tool enabled. */
  fullEstTokens: number;
  /** Percentage reduction vs full, rounded (0 when nothing is saved). */
  reductionPct: number;
}

// ---------------------------------------------------------------------------
// Profile definitions — every explicit name verified (see test)
// ---------------------------------------------------------------------------

export const TOOL_PROFILE_DEFS: Readonly<Record<ToolProfileId, ToolProfileDef>> = {
  minimal: {
    id: "minimal",
    label: "Minimal",
    description:
      "Core read/check/subagent/memory tools only — tiny prompt footprint for short or focused threads.",
    servers: [],
    tools: [
      // Read
      "web_search",
      "web_fetch",
      "browser_open",
      "browser_snapshot",
      "browser_click",
      "browser_type",
      // Check
      "run_checks",
      "logs_tail",
      // Subagent
      "spawn_subagent",
      "subagent_status",
      "subagent_cancel",
      "delegate_task",
      // Memory
      "memory_save",
      "memory_search",
      "memory_get",
      // Time
      "time_now",
    ],
  },
  frontend: {
    id: "frontend",
    label: "Frontend",
    description:
      "Whole browser server + UI verification helpers + run_checks + GraphRAG context + project memory.",
    servers: ["browser"],
    tools: [
      "run_checks",
      "graph_overview",
      "graph_context",
      "html_preview",
      "html_render",
      "memory_save",
      "memory_search",
      "memory_get",
    ],
  },
  backend_infra: {
    id: "backend_infra",
    label: "Backend & Infra",
    description:
      "Whole devtools server (DB/docker/k8s/health/observability/deploy) + whole orchestration server.",
    servers: ["devtools", "orchestration"],
    tools: [],
  },
  full: {
    id: "full",
    label: "Full",
    description: "Everything enabled — all built-in MCP servers and tools.",
    servers: ["browser", "devtools", "orchestration"],
    tools: [],
  },
};

/** Resolve a profile id to its definition; `null` for unknown ids (honest). */
export function resolveToolProfile(id: string): ToolProfileDef | null {
  return isToolProfileId(id) ? TOOL_PROFILE_DEFS[id] : null;
}

export function isToolProfileId(id: unknown): id is ToolProfileId {
  return typeof id === "string" && (TOOL_PROFILE_IDS as readonly string[]).includes(id);
}

// ---------------------------------------------------------------------------
// Overrides
// ---------------------------------------------------------------------------

/**
 * Fold override layers in precedence order (`global → project → thread`):
 * includes and excludes concat with dedupe; a name excluded by any layer is
 * excluded overall (exclude wins — enforced again in {@link filterToolsByProfile}).
 */
export function mergeProfileOverrides(
  ...layers: ReadonlyArray<ToolProfileOverrides | undefined>
): ToolProfileOverrides {
  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const layer of layers) {
    if (!layer) continue;
    for (const name of layer.include ?? []) include.add(name);
    for (const name of layer.exclude ?? []) {
      include.delete(name);
      exclude.add(name);
    }
  }
  return { include: [...include], exclude: [...exclude] };
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

function toolAllowedByProfile(tool: ProfileToolLike, def: ToolProfileDef): boolean {
  if (def.id === "full") return true;
  if (tool.server !== undefined && def.servers.includes(tool.server)) return true;
  return def.tools.includes(tool.name);
}

/**
 * Filter a live tool list down to a profile. Tools are matched by owning
 * `server` (whole-server inclusion) or explicit profile name; overrides apply
 * last and `exclude` always wins over `include`. Unmatched names in overrides
 * are silently inert (never error — profiles degrade gracefully).
 */
export function filterToolsByProfile<T extends ProfileToolLike>(
  tools: readonly T[],
  profile: ToolProfileId | ToolProfileDef | (string & {}),
  overrides?: ToolProfileOverrides,
): T[] {
  const def = typeof profile === "string" ? resolveToolProfile(profile) : profile;
  if (!def) return [...tools]; // unknown profile → honest no-op (all tools)
  const include = new Set(overrides?.include ?? []);
  const exclude = new Set(overrides?.exclude ?? []);
  return tools.filter((tool) => {
    if (exclude.has(tool.name)) return false;
    if (include.has(tool.name)) return true;
    return toolAllowedByProfile(tool, def);
  });
}

// ---------------------------------------------------------------------------
// Honest token estimation
// ---------------------------------------------------------------------------

function toolSchemaChars(tool: ProfileToolLike): number {
  const schema = tool.inputSchema === undefined ? {} : tool.inputSchema;
  return JSON.stringify({ name: tool.name, description: tool.description ?? "", inputSchema: schema }).length;
}

/**
 * Approximate prompt tokens for a tool list: `Math.ceil(chars / 4)` over
 * `name + description + inputSchema` JSON. An estimate — always render with a
 * `~` prefix (see {@link formatTokenEstimate}); never claim exact tokenizer
 * counts.
 */
export function estimateToolSchemaTokens(tools: readonly ProfileToolLike[]): number {
  let chars = 0;
  for (const tool of tools) chars += toolSchemaChars(tool);
  return Math.ceil(chars / 4);
}

/** Format a token estimate for display: `~1,234`. The `~` lives here. */
export function formatTokenEstimate(tokens: number): string {
  return `~${tokens.toLocaleString("en-US")}`;
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

/** Live per-profile summary (counts + honest `~` token estimates + reduction %). */
export function summarizeToolProfiles(tools: readonly ProfileToolLike[]): ToolProfileSummary[] {
  const fullEstTokens = estimateToolSchemaTokens(tools);
  const summaries: ToolProfileSummary[] = [];
  for (const def of Object.values(TOOL_PROFILE_DEFS)) {
    const enabled = filterToolsByProfile(tools, def);
    const estTokens = estimateToolSchemaTokens(enabled);
    const reductionPct =
      fullEstTokens > 0 && estTokens < fullEstTokens
        ? Math.round((1 - estTokens / fullEstTokens) * 100)
        : 0;
    summaries.push({
      id: def.id,
      label: def.label,
      description: def.description,
      count: enabled.length,
      total: tools.length,
      estTokens,
      fullEstTokens,
      reductionPct,
    });
  }
  return summaries;
}
