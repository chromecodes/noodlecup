import type { ReactNode } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { Plus } from "lucide-react";
import type { ProviderHarnessGroup } from "../../../lib/providerGroups.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Badge } from "../../ui/badge.js";
import { ProviderInstanceRow, type ProviderRowActions } from "./ProviderInstanceRow.js";

/**
 * One harness group (blueprint §2.1): full-color ProviderIcon + displayName +
 * count Badge + auth-method labels in the header, the group's instance rows,
 * and an "Add account to \<harness\>" ghost row. A group with zero profiles
 * renders only when the harness filter selects it (then it shows the
 * empty-group note + the same CTA).
 */
export function ProviderGroupSection({
  group,
  expandedId,
  refreshingIds,
  hasActiveLoginFor,
  actions,
  onToggleExpand,
  onAddAccount,
  renderDetail,
}: {
  group: ProviderHarnessGroup;
  expandedId: string | null;
  refreshingIds: ReadonlySet<string>;
  hasActiveLoginFor: (profileId: string) => boolean;
  actions: ProviderRowActions;
  onToggleExpand: (profileId: string) => void;
  onAddAccount: (harnessId: string) => void;
  renderDetail: (profile: ProfileRecord) => ReactNode;
}) {
  return (
    <section className="mb-4" aria-label={`${group.displayName} accounts`}>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <ProviderIcon harnessId={group.harnessId} className="h-4 w-4" />
        <h3 className="text-sm font-medium text-[var(--foreground)]">{group.displayName}</h3>
        <Badge variant="muted">{group.profiles.length}</Badge>
        {group.authMethodLabels.length > 0 ? (
          <span className="min-w-0 truncate text-xs text-[var(--subtle-foreground)]">
            {group.authMethodLabels.join(" · ")}
          </span>
        ) : null}
      </div>
      <div className="space-y-1.5">
        {group.profiles.map((profile) => (
          <ProviderInstanceRow
            key={profile.id}
            profile={profile}
            expanded={expandedId === profile.id}
            refreshing={refreshingIds.has(profile.id)}
            hasActiveLogin={hasActiveLoginFor(profile.id)}
            actions={actions}
            onToggle={() => onToggleExpand(profile.id)}
          >
            {renderDetail(profile)}
          </ProviderInstanceRow>
        ))}
        {group.profiles.length === 0 ? (
          <p className="rounded-md border border-dashed border-[var(--border-hairline)] px-3 py-2 text-xs text-[var(--subtle-foreground)]">
            No accounts for {group.displayName} yet.
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => onAddAccount(group.harnessId)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-dashed border-[var(--border-hairline)] px-3 py-2 text-xs text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add account to {group.displayName}
        </button>
      </div>
    </section>
  );
}