import type { ProfileRecord } from "@noodlecup/domain";
import { ArrowRight, User } from "lucide-react";
import { profileSummaryText, readyProfiles } from "../../lib/profileSummary.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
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
      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <User className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[var(--foreground)]">Provider accounts</div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{summary}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button
                variant="default"
                size="sm"
                onClick={() => onNavigate?.("providers")}
                aria-label="Manage Providers and Accounts"
              >
                <span>Manage Providers &amp; Accounts</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <span className="text-[11px] text-[var(--subtle-foreground)]">
                {ready.length} of {profiles.length} signed in
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Card className="p-4">
        <div className="text-sm font-medium text-[var(--foreground)]">Theme</div>
        <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
          Theme and surface hierarchy live in their own home — open{" "}
          <button
            type="button"
            onClick={() => onNavigate?.("appearance")}
            className="cursor-pointer rounded font-medium text-[var(--foreground)] underline decoration-[var(--border)] underline-offset-2 transition outline-none hover:decoration-[var(--muted-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            Settings → Appearance
          </button>{" "}
          to switch between dark and light mode.
        </p>
      </Card>
    </div>
  );
}
