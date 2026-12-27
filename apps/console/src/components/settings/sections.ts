import {
  BookOpen,
  Cable,
  CalendarClock,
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
  | "tools"
  | "plugins"
  | "secrets"
  | "connections"
  | "services"
  | "automations"
  | "memory"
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
}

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
  },
  {
    id: "threads",
    label: "Threads",
    description: "Project/thread defaults, snooze rules, auto-settle, and local thread import.",
    icon: MessageSquareText,
  },
  {
    // Profile & Theme moved here from the activity rail (blueprint §2.3):
    // an honest provider-account summary with a one-click jump to Providers.
    id: "profile",
    label: "Profile",
    description: "Provider account sign-in status and quick jump to Providers.",
    icon: User,
  },
  {
    id: "providers",
    label: "Providers",
    description: "Provider profiles, API keys, default models, and quotas.",
    icon: KeyRound,
  },
  {
    id: "tools",
    label: "Tools",
    description: "Built-in and custom MCP servers, presets, imports, and the exposed /mcp endpoint.",
    icon: Wrench,
  },
  {
    // Phase T9.4: plugin registry, trust levels, permissions & marketplace.
    id: "plugins",
    label: "Plugins",
    description: "Installed plugins, trust levels, permissions, and the marketplace.",
    icon: PackageOpen,
  },
  {
    id: "secrets",
    label: "Secrets",
    description: "Agent secret requests fulfilled into SecretStore — values never touch chat or SQLite.",
    icon: KeySquare,
  },
  {
    id: "connections",
    label: "Connections",
    description: "SSH hosts, ~/.ssh/config aliases, and opt-in Tailscale serve.",
    icon: Cable,
  },
  {
    id: "services",
    label: "Databases & Services",
    description: "Read-only database registry and managed local service processes.",
    icon: Server,
  },
  {
    id: "automations",
    label: "Automations",
    description: "Scheduled prompts — recurring cron or one-time runs.",
    icon: CalendarClock,
  },
  {
    id: "memory",
    label: "Memory",
    description: "Persistent project and global learnings (secret-guarded).",
    icon: BookOpen,
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme, surface hierarchy, and activity rail badges.",
    icon: Palette,
  },
  {
    id: "keyboard",
    label: "Keyboard",
    description: "Keyboard shortcuts reference.",
    icon: Keyboard,
  },
  {
    id: "updates",
    label: "Updates",
    description: "Current version and update status.",
    icon: Package,
  },
  {
    id: "help",
    label: "Help & Community",
    description: "Repository, issue tracker, and local handover docs.",
    icon: LifeBuoy,
  },
];
