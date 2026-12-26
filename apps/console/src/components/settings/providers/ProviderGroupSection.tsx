import { Plus } from "lucide-react";
import type { ProviderHarnessGroup } from "../../../lib/providerGroups.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Badge } from "../../ui/badge.js";
import { ProviderInstanceRow } from "./ProviderInstanceRow.js";

/**
 * One harness group inside the master list pane (blueprint §2.9): compact
 * header (full-color ProviderIcon + displayName + count Badge + a subtle
 * "+" button that adds an account directly to this harness) above tight,
 * scannable account rows. A group with zero profiles renders only when the
 * harness filter selects it (then it shows the empty-group note + the same
 * add CTA).
 */
export function ProviderGroupSection({
  group,
  selectedId,
  onSelect,
  onAddAccount,
}: {
  group: ProviderHarnessGroup;
  /** Selected profile id (master-list selection). */
  selectedId: string | null;
  onSelect: (profileId: string) => void;
  onAddAccount: (harnessId: string) => void;
}) {
  return (
    <section aria-label={`${group.displayName} accounts`}>
      <div className="flex items-center gap-1.5 px-1.5 pb-1 pt-1.5">
        <ProviderIcon harnessId={group.harnessId} className="h-3.5 w-3.5" />
        <h3 className="min-w-0 flex-1 truncate text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
          {group.displayName}
        </h3>
        <Badge variant="muted">{group.profiles.length}</Badge>
        <button
          type="button"
          aria-label={`Add account to ${group.displayName}`}
          title={`Add account to ${group.displayName}`}
          onClick={() => onAddAccount(group.harnessId)}
          className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <ul className="space-y-0.5">
        {group.profiles.map((profile) => (
          <ProviderInstanceRow
            key={profile.id}
            profile={profile}
            selected={selectedId === profile.id}
            onSelect={() => onSelect(profile.id)}
          />
        ))}
      </ul>
      {group.profiles.length === 0 ? (
        <p className="px-1.5 py-1 text-[11px] text-[var(--subtle-foreground)]">
          No accounts for {group.displayName} yet — use + to add one.
        </p>
      ) : null}
    </section>
  );
}