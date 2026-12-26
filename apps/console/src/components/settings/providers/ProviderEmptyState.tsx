import { Plus, Terminal } from "lucide-react";
import { Button } from "../../ui/button.js";

/**
 * Section empty state (blueprint §2.8, G15 — T3 V1's `Empty` block adapted
 * to our primitives): centered icon + title + one-line description + the
 * section's primary CTA. Mirrors the App start-page tone.
 */
export function ProviderEmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-[var(--radius)] border border-dashed border-[var(--border-hairline)] px-6 py-12 text-center">
      <Terminal className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden="true" />
      <div className="text-sm font-medium text-[var(--foreground)]">No provider accounts yet</div>
      <p className="max-w-sm text-xs leading-relaxed text-[var(--muted-foreground)]">
        Connect an agent account — an API key or an interactive sign-in — to start running threads.
      </p>
      <Button variant="default" size="md" className="mt-2" onClick={onAdd}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        <span>Add provider / key</span>
      </Button>
    </div>
  );
}