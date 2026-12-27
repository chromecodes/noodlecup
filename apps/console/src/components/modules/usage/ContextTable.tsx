import type { ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import type { ThreadContext } from "../../../api.js";
import { formatTokens } from "../../../lib/format.js";
import { ContextDonut } from "../../ContextDonut.js";
import { ProviderIcon } from "../../ProviderIcon.js";

/**
 * Thread Context Usage table (Limits tab). Reuses `ContextDonut`; estimated
 * values always carry the `~` prefix and rows open the thread on click —
 * nothing here fabricates a context number.
 */
export function ContextTable({
  threads,
  contexts,
  profiles,
  onOpenThread,
}: {
  threads: readonly ThreadRecord[];
  contexts: Record<string, ThreadContext>;
  profiles: readonly ProfileRecord[];
  onOpenThread: (threadId: string) => void;
}) {
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const sortedThreads = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);

  if (sortedThreads.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
        No threads yet.
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] text-[11px] text-[var(--subtle-foreground)]">
              <th scope="col" className="px-3 py-2 font-medium">Thread</th>
              <th scope="col" className="hidden px-3 py-2 font-medium sm:table-cell">Model</th>
              <th scope="col" className="px-3 py-2 font-medium">Context</th>
              <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Last compacted</th>
            </tr>
          </thead>
          <tbody>
            {sortedThreads.map((thread) => {
              const ctx = contexts[thread.id];
              const usedPct = ctx?.usedPct ?? null;
              const estimated = ctx?.estimated === true;
              const prefix = estimated ? "~" : "";
              const usageLabel =
                ctx && (ctx.usedTokens !== null || usedPct !== null)
                  ? `${prefix}${formatTokens(ctx.usedTokens)}${ctx.limitTokens !== null ? ` / ${formatTokens(ctx.limitTokens)}` : ""}${usedPct !== null ? ` (${prefix}${Math.round(usedPct)}%)` : ""}`
                  : "—";
              const profile = profileById.get(thread.profileId);
              return (
                <tr
                  key={thread.id}
                  onClick={() => onOpenThread(thread.id)}
                  className="cursor-pointer border-b border-[var(--border-hairline)] transition last:border-b-0 hover:bg-[var(--state-hover)]"
                  title={thread.title}
                >
                  <td className="max-w-[280px] px-3 py-2">
                    <span className="flex items-center gap-2">
                      <ProviderIcon harnessId={profile?.harnessId} className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                      <span className="min-w-0 truncate font-medium text-[var(--foreground)]">{thread.title}</span>
                    </span>
                  </td>
                  <td className="hidden max-w-[180px] truncate px-3 py-2 text-[var(--muted-foreground)] sm:table-cell">
                    {thread.model ?? profile?.defaultModel ?? "—"}
                  </td>
                  <td className="px-3 py-2 text-[var(--muted-foreground)]">
                    <span className="inline-flex items-center gap-1.5">
                      <ContextDonut pct={usedPct} label={usedPct !== null ? `Context ${prefix}${Math.round(usedPct)}% used` : "Context not reported"} />
                      <span className="font-mono tabular-nums">{usageLabel}</span>
                    </span>
                  </td>
                  <td className="hidden px-3 py-2 tabular-nums text-[var(--subtle-foreground)] md:table-cell">
                    {ctx?.lastCompactedAt ? new Date(ctx.lastCompactedAt).toLocaleString() : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}