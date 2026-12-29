/**
 * Pure, React-free UI helpers for external app MCP integrations & OAuth health
 * (docs/app-connect-mcp-blueprint.md §4.4).
 */

import type {
  McpAuthKind,
  McpOauthHealthSnapshot,
  McpOauthHealthState,
  McpPresetRecord,
  McpServerRecordExtended,
} from "./connectionsTypes.js";

export type BadgeToneVariant = "success" | "warning" | "destructive" | "outline" | "muted";

export interface OauthBadgeMeta {
  label: string;
  variant: BadgeToneVariant;
}

/** Map an OAuth health state into an honest label + semantic badge variant. */
export function deriveOauthHealthBadge(
  state: McpOauthHealthState | null | undefined,
  fallbackConnected = false,
): OauthBadgeMeta {
  const effective: McpOauthHealthState = state ?? (fallbackConnected ? "connected" : "not_connected");
  switch (effective) {
    case "connected":
      return { label: "Connected", variant: "success" };
    case "expiring_soon":
      return { label: "Expiring soon", variant: "warning" };
    case "expired":
      return { label: "Expired", variant: "warning" };
    case "needs_reauth":
      return { label: "Needs sign-in", variant: "destructive" };
    case "configured":
      return { label: "Configured", variant: "outline" };
    case "not_connected":
    default:
      return { label: "Not connected", variant: "muted" };
  }
}

/** Honest relative expiry text (`null` → `"Unknown"`). */
export function formatTokenExpiry(expiresAt: number | null | undefined, nowMs: number = Date.now()): string {
  if (expiresAt === null || expiresAt === undefined || !Number.isFinite(expiresAt)) return "Unknown";
  const diffMs = expiresAt - nowMs;
  if (diffMs <= 0) return "Expired";
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return "Expires in <1m";
  if (minutes < 60) return `Expires in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Expires in ${hours}h`;
  const days = Math.round(hours / 24);
  return `Expires in ${days}d`;
}

/** Data-driven auth badge label & hint for any curated app preset. */
export function describePresetAuth(
  preset: Pick<McpPresetRecord, "authKind" | "transport" | "envNames" | "headerNames" | "oauthNotes">,
): { label: string; variant: BadgeToneVariant; hint: string } {
  const kind: McpAuthKind =
    preset.authKind ??
    (preset.transport === "http"
      ? "oauth_auto"
      : preset.envNames.length > 0
        ? "api_key"
        : "none");
  switch (kind) {
    case "oauth_auto":
      return {
        label: "1-click OAuth",
        variant: "outline",
        hint: preset.oauthNotes?.trim() || "Auto-discovers OAuth and opens your browser to connect.",
      };
    case "oauth_manual":
      return {
        label: "OAuth App",
        variant: "warning",
        hint: preset.oauthNotes?.trim() || "Enter your OAuth Client ID and Secret, then sign in.",
      };
    case "api_key":
      return {
        label: "API Key",
        variant: "muted",
        hint: preset.oauthNotes?.trim() || "Enter required keys — stored write-only in SecretStore.",
      };
    case "local_creds":
      return {
        label: "Local Creds",
        variant: "muted",
        hint: preset.oauthNotes?.trim() || "Uses credentials already configured on this machine.",
      };
    case "none":
    default:
      return {
        label: "No Auth",
        variant: "success",
        hint: preset.oauthNotes?.trim() || "Works out of the box with no credentials.",
      };
  }
}

/**
 * Find the matching installed `mcp_servers` record for a preset (by exact name
 * or matching normalized endpoint/package URL). Pure so tests never need DOM.
 */
export function findMatchingServerForPreset(
  preset: McpPresetRecord,
  servers: readonly McpServerRecordExtended[],
): McpServerRecordExtended | null {
  const presetName = preset.name.trim().toLowerCase();
  const presetId = preset.id.trim().toLowerCase();
  const presetUrl = preset.url ? preset.url.trim().replace(/\/+$/, "").toLowerCase() : null;
  for (const srv of servers) {
    if (srv.builtinId) continue;
    const srvName = srv.name.trim().toLowerCase();
    if (srvName === presetName || srvName === presetId) return srv;
    if (presetUrl && srv.url && srv.url.trim().replace(/\/+$/, "").toLowerCase() === presetUrl) {
      return srv;
    }
    if (
      preset.transport === "stdio" &&
      srv.transport === "stdio" &&
      preset.args.length > 0 &&
      preset.args.every((arg) => srv.args.includes(arg))
    ) {
      return srv;
    }
  }
  return null;
}

/** Case-insensitive search across preset name, description, category, and id. */
export function filterPresetsByQuery(
  presets: readonly McpPresetRecord[],
  query: string,
): McpPresetRecord[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...presets];
  return presets.filter(
    (p) =>
      p.name.toLowerCase().includes(needle) ||
      p.description.toLowerCase().includes(needle) ||
      p.category.toLowerCase().includes(needle) ||
      p.id.toLowerCase().includes(needle),
  );
}

/** Derive compact one-line status summary for an installed server/integration card. */
export function summarizeIntegrationStatus(
  server: McpServerRecordExtended | null,
  health?: McpOauthHealthSnapshot | null,
): string {
  if (!server) return "Not added";
  const parts: string[] = [];
  if (!server.enabled) parts.push("Disabled");
  const tools = health?.lastToolCount ?? server.lastToolCount ?? null;
  if (tools !== null && tools !== undefined) {
    parts.push(`${tools} tool${tools === 1 ? "" : "s"}`);
  }
  if (server.transport === "http" && (health?.expiresAt !== undefined || server.oauthConnected)) {
    const exp = formatTokenExpiry(health?.expiresAt);
    if (exp !== "Unknown") parts.push(exp);
  }
  if (parts.length === 0) {
    return server.oauthConnected ? "Connected" : server.enabled ? "Configured" : "Disabled";
  }
  return parts.join(" · ");
}
