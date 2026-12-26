import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import type { HarnessInfo } from "../api.js";
import type { ThemeMode } from "../lib/prefs.js";
import { SettingsView } from "./settings/SettingsView.js";
import type { SettingsSectionId } from "./settings/sections.js";

export interface ProvidersViewProps {
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  secretBackend: string;
  notice?: string | null;
  onDismissNotice?: () => void;
  onBack: () => void;
  onChanged: () => Promise<void>;
  theme: ThemeMode;
  onToggleTheme: () => void;
  /** Optional deep link; defaults to the General section. */
  initialSection?: SettingsSectionId;
  /** P1 seam: live per-profile discoveries (Providers catalog); undefined → lazy fetch. */
  discoveries?: Record<string, ProfileDiscovery>;
  /** P1 seam: profile ids with an in-flight discover request. */
  discoverLoading?: ReadonlySet<string>;
}

/**
 * Thin wrapper kept for `App.tsx` compatibility: the former crowded
 * single-scroll providers screen now renders the calm 2-pane settings page
 * (`<SettingsView {...props} />`) with the exact same prop signature plus an
 * optional `initialSection` deep link. All provider management logic lives in
 * `settings/ProvidersSection.tsx` (moved here from this file — zero
 * duplication).
 */
export function ProvidersView(props: ProvidersViewProps) {
  return <SettingsView {...props} />;
}
