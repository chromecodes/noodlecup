import {
  Blocks,
  BookOpen,
  Cable,
  CalendarClock,
  Clock,
  KeyRound,
  Keyboard,
  KeySquare,
  LifeBuoy,
  MessageSquareText,
  Package,
  PackageOpen,
  Palette,
  Server,
  SlidersHorizontal,
  Smartphone,
  User,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** The settings sections, identified by their sidebar navigation id. */
export type SettingsSectionId =
  | "general"
  | "threads"
  | "profile"
  | "providers"
  | "integrations"
  | "tools"
  | "plugins"
  | "secrets"
  | "connections"
  | "mobile"
  | "services"
  | "automations"
  | "memory"
  | "time"
  | "appearance"
  | "keyboard"
  | "updates"
  | "help";

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  label: string;
  /** One-line subtitle shown under the section title. */
  description: string;
  icon: LucideIcon;
  /** Nav group this section belongs to (see `SETTINGS_GROUPS`). */
  group: SettingsGroupId;
}

/** Data-driven nav grouping ids — rendered by `SettingsNavList` from metadata. */
export type SettingsGroupId = "workspace" | "agents" | "system" | "preferences";

export interface SettingsGroupMeta {
  id: SettingsGroupId;
  label: string;
}

/**
 * Group registry (blueprint §Part 2.2): order defines nav order; every
 * `SETTINGS_SECTIONS` entry must map to exactly one of these ids — enforced
 * by `sections.test.ts` and `groupedSettingsSections()`.
 */
export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  { id: "workspace", label: "Workspace" },
  { id: "agents", label: "Agents & Tools" },
  { id: "system", label: "Infrastructure" },
  { id: "preferences", label: "Preferences" },
];

/** Section opened when `SettingsView` mounts without an explicit deep link. */
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "general";

/**
 * Data-driven section registry — the Settings nav pane maps over this array,
 * so adding or reordering sections never requires touching the navigation
 * layout (zero `if/else` nav sprawl).
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: "general",
    label: "General",
    description: "Startup module, text-to-speech, and secret storage.",
    icon: SlidersHorizontal,
    group: "workspace",
  },
  {
    id: "threads",
    label: "Threads",
    description: "Project/thread defaults, snooze rules, auto-settle, and local thread import.",
    icon: MessageSquareText,
    group: "workspace",
  },
  {
    // Profile & Theme moved here from the activity rail (blueprint §2.3):
    // an honest provider-account summary with a one-click jump to Providers.
    id: "profile",
    label: "Profile",
    description: "Provider account sign-in status and quick jump to Providers.",
    icon: User,
    group: "workspace",
  },
  {
    id: "providers",
    label: "Providers",
    description: "Provider profiles, API keys, default models, and quotas.",
    icon: KeyRound,
    group: "agents",
  },
  {
    id: "integrations",
    label: "Integrations",
    description: "Connect Notion, Obsidian, Google Calendar, Gmail, Drive, Outlook, Slack, Linear, Figma, Stripe, and more.",
    icon: Blocks,
    group: "agents",
  },
  {
    id: "tools",
    label: "Tools",
    description: "Built-in and custom MCP servers, presets, imports, and the exposed /mcp endpoint.",
    icon: Wrench,
    group: "agents",
  },
  {
    // Phase T9.4: plugin registry, trust levels, permissions & marketplace.
    id: "plugins",
    label: "Plugins",
    description: "Installed plugins, trust levels, permissions, and the marketplace.",
    icon: PackageOpen,
    group: "agents",
  },
  {
    id: "secrets",
    label: "Secrets",
    description: "Agent secret requests fulfilled into SecretStore — values never touch chat or SQLite.",
    icon: KeySquare,
    group: "agents",
  },
  {
    id: "connections",
    label: "Connections",
    description: "SSH hosts, ~/.ssh/config aliases, and opt-in Tailscale serve.",
    icon: Cable,
    group: "system",
  },
  {
    id: "mobile",
    label: "Mobile Connect",
    description: "Pair a phone PWA over Tailscale or LAN, manage devices, and configure Web Push alerts.",
    icon: Smartphone,
    group: "system",
  },
  {
    id: "services",
    label: "Databases & Services",
    description: "Read-only database registry and managed local service processes.",
    icon: Server,
    group: "system",
  },
  {
    id: "automations",
    label: "Automations",
    description: "Scheduled prompts — recurring cron or one-time runs.",
    icon: CalendarClock,
    group: "system",
  },
  {
    id: "memory",
    label: "Memory",
    description: "Persistent project and global learnings (secret-guarded).",
    icon: BookOpen,
    group: "workspace",
  },
  {
    id: "time",
    label: "Time & Date",
    description: "Timezone, formats, working hours, and agent time/calendar awareness.",
    icon: Clock,
    group: "preferences",
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme, surface hierarchy, and activity rail badges.",
    icon: Palette,
    group: "preferences",
  },
  {
    id: "keyboard",
    label: "Keyboard",
    description: "Keyboard shortcuts reference.",
    icon: Keyboard,
    group: "preferences",
  },
  {
    id: "updates",
    label: "Updates",
    description: "Current version and update status.",
    icon: Package,
    group: "preferences",
  },
  {
    id: "help",
    label: "Help & Community",
    description: "Repository, issue tracker, and local handover docs.",
    icon: LifeBuoy,
    group: "preferences",
  },
];

/**
 * Group the section registry for the Settings nav: sections in `SETTINGS_GROUPS`
 * order, preserving the registry order inside each group. Unknown groups sort
 * last so a typo can never orphan a section silently in tests/UI.
 */
export function groupedSettingsSections(
  sections: readonly SettingsSectionMeta[] = SETTINGS_SECTIONS,
  groups: readonly SettingsGroupMeta[] = SETTINGS_GROUPS,
): Array<{ group: SettingsGroupMeta; sections: SettingsSectionMeta[] }> {
  const byId = new Map(groups.map((g) => [g.id, { group: g, sections: [] as SettingsSectionMeta[] }]));
  const orphans: SettingsSectionMeta[] = [];
  for (const section of sections) {
    const bucket = byId.get(section.group);
    if (bucket) bucket.sections.push(section);
    else orphans.push(section);
  }
  const grouped = groups.flatMap((g) => {
    const bucket = byId.get(g.id);
    return bucket && bucket.sections.length > 0 ? [bucket] : [];
  });
  return orphans.length > 0
    ? [...grouped, { group: { id: "preferences" as SettingsGroupId, label: "Other" }, sections: orphans }]
    : grouped;
}

/**
 * Case-insensitive nav quick-filter: matches a section's label or description.
 * Empty query returns everything unchanged.
 */
export function filterSettingsSections(
  sections: readonly SettingsSectionMeta[],
  query: string,
): SettingsSectionMeta[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...sections];
  return sections.filter(
    (s) => s.label.toLowerCase().includes(needle) || s.description.toLowerCase().includes(needle),
  );
}
