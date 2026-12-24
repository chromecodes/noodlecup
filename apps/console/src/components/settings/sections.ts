import { KeyRound, Keyboard, LifeBuoy, Package, Palette, SlidersHorizontal, User } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** The settings sections, identified by their sidebar navigation id. */
export type SettingsSectionId =
  | "general"
  | "profile"
  | "providers"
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
