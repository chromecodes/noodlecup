/**
 * Pure helpers for the Settings → Plugins trust & permission UI
 * (Phase T9 plan §3 T9.4).
 *
 * Safe-by-default model: `declarative` plugins ship metadata/skills only
 * (zero host JS), while `code` plugins run arbitrary code on the user's
 * machine and stay BLOCKED until explicitly approved. These helpers map that
 * model to honest labels, risk tones, and human-readable scope descriptions —
 * never fabricating permissions the manifest did not declare.
 */

import type { InstalledPluginRecord, PluginPermission, PluginTrustLevel } from "./phaseT9Types.js";

/** Risk tier for one permission (drives the chip tone). */
export type PermissionRisk = "low" | "medium" | "high";

/** Badge variant tone for risk levels (matches `components/ui/badge.tsx`). */
export type RiskTone = "muted" | "warning" | "destructive";

/** The explicit permission allowlist from `@noodlecup/plugin-sdk`. */
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  "ui:module",
  "ui:panel",
  "mcp:register",
  "skill:provide",
  "api:routes",
  "fs:project",
] as const;

/** Human-readable scope description for each known permission. */
export const PERMISSION_DESCRIPTIONS: Record<PluginPermission, string> = {
  "ui:module": "Adds a read-only module view to the activity rail.",
  "ui:panel": "Adds a panel inside the right-hand Sub Actions column.",
  "mcp:register": "Registers MCP tools the agent may call.",
  "skill:provide": "Ships a SKILL.md playbook the harness may load.",
  "api:routes": "Exposes HTTP routes on the local Noodlecup server.",
  "fs:project": "Reads and writes files inside the active project root.",
};

/** Risk tier per permission — the honest severity of each capability. */
export const PERMISSION_RISKS: Record<PluginPermission, PermissionRisk> = {
  "ui:module": "low",
  "ui:panel": "low",
  "mcp:register": "medium",
  "skill:provide": "medium",
  "api:routes": "high",
  "fs:project": "high",
};

/** True for permissions in the SDK allowlist. */
export function isKnownPermission(value: string): value is PluginPermission {
  return (PLUGIN_PERMISSIONS as readonly string[]).includes(value);
}

/** One rendered permission chip. */
export interface PermissionChip {
  /** Raw manifest string (known or not). */
  permission: string;
  /** Human-readable label (permission id, spaces → none). */
  label: string;
  /** Risk tier; unknown permissions degrade to `medium` (cautious default). */
  risk: PermissionRisk;
  /** Badge tone derived from {@link riskTone}. */
  tone: RiskTone;
  /** Scope description; unknown permissions get an honest caveat. */
  description: string;
}

/** Map a risk tier to a badge tone (OKLCH-token badges only). */
export function riskTone(risk: PermissionRisk): RiskTone {
  switch (risk) {
    case "low":
      return "muted";
    case "medium":
      return "warning";
    case "high":
      return "destructive";
  }
}

/**
 * Normalize one raw manifest permission string into a chip. Unknown strings
 * are kept (honest — the manifest really declared them) but flagged with a
 * cautious `medium` risk and an "not in the SDK allowlist" note.
 */
export function permissionChip(raw: string): PermissionChip {
  if (isKnownPermission(raw)) {
    const risk = PERMISSION_RISKS[raw];
    return {
      permission: raw,
      label: raw,
      risk,
      tone: riskTone(risk),
      description: PERMISSION_DESCRIPTIONS[raw],
    };
  }
  return {
    permission: raw,
    label: raw,
    risk: "medium",
    tone: riskTone("medium"),
    description: "Not in the SDK permission allowlist — treat as unreviewed.",
  };
}

/** Chips for a plugin's declared permissions (input order preserved). */
export function permissionChips(permissions: readonly string[]): PermissionChip[] {
  return permissions.map(permissionChip);
}

/** Trust-level display metadata. */
export interface TrustLevelMeta {
  label: string;
  /** Badge tone: declarative = calm success, code = destructive warning. */
  tone: "success" | "destructive";
  description: string;
}

/** Honest trust-level labels + tones for badges and dialogs. */
export function trustLevelMeta(level: PluginTrustLevel): TrustLevelMeta {
  if (level === "code") {
    return {
      label: "Code (Full Trust)",
      tone: "destructive",
      description:
        "Runs arbitrary code on this machine. Blocked until you explicitly approve it, and every activation is audit-logged.",
    };
  }
  return {
    label: "Declarative",
    tone: "success",
    description: "No host code runs — manifests, skills, and UI metadata only.",
  };
}

/**
 * True when a `code` plugin still needs explicit approval before it may run.
 * Declarative plugins never require approval (they cannot execute code).
 */
export function requiresApproval(
  record: Pick<InstalledPluginRecord, "trustLevel" | "approved">,
): boolean {
  return record.trustLevel === "code" && !record.approved;
}

/** True when a record is safe to toggle enabled without an approval gate. */
export function canToggleEnabled(
  record: Pick<InstalledPluginRecord, "trustLevel" | "approved">,
): boolean {
  return !requiresApproval(record);
}