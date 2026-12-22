import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { Info } from "lucide-react";
import { Card } from "../ui/card.js";

/**
 * Updates: the current version from `@noodlecup/domain` plus an honest
 * status note. There is no update checker yet — this section never
 * fabricates an update check or a fake “Up to date!” timestamp.
 */
export function UpdatesSection() {
  return (
    <div className="space-y-6">
      <Card className="p-4">
        <div className="text-sm font-medium text-[var(--foreground)]">Current version</div>
        <div className="mt-2.5 inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-xs text-[var(--foreground)]">
          v{NOODLECUP_VERSION}
        </div>
      </Card>

      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[var(--foreground)]">Update status</div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Automatic update checks are not configured yet. Pull the latest changes from origin/main
              and rebuild to update.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
