import type { ProfileRecord } from "@noodlecup/domain";
import { ArrowRight, UserRound } from "lucide-react";
import { profileSummaryText, readyProfiles } from "../../lib/profileSummary.js";
import { Button } from "../ui/button.js";
import { SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";
import type { SettingsSectionId } from "./sections.js";

export interface ProfileSectionProps {
  profiles: ProfileRecord[];
  /** Jump straight to another Settings section (e.g. Providers). */
  onNavigate?: (section: SettingsSectionId) => void;
}

/**
 * Profile settings (blueprint §2.3 — Profile moved out of the activity rail
 * into Settings): the exact honest provider-account summary (`ready` of
 * `total` signed in, first signed-in account label) plus a clean button
 * jumping straight to Providers. Theme lives cleanly in Appearance — no
 * duplication here.
 */
export function ProfileSection({ profiles, onNavigate }: ProfileSectionProps) {
  const ready = readyProfiles(profiles);
  const summary = profileSummaryText(profiles);

  return (
    <div className="space-y-6">
      <SettingsGroup title="Provider accounts">
        <SettingsRow
          title="Sign-in status"
          description={summary}
          meta={
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--subtle-foreground)]">
              <UserRound className="h-3 w-3" aria-hidden="true" />
              {ready.length} of {profiles.length} signed in
            </span>
          }
          actions={
            <Button
              variant="default"
              size="sm"
              onClick={() => onNavigate?.("providers")}
              aria-label="Manage Providers and Accounts"
            >
              <span>Manage Providers &amp; Accounts</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="Personalization">
        <SettingsRow
          title="Theme"
          description="Theme and surface hierarchy live in their own home."
          actions={
            <Button variant="secondary" size="sm" onClick={() => onNavigate?.("appearance")}>
              Open Appearance
            </Button>
          }
        />
      </SettingsGroup>
    </div>
  );
}
