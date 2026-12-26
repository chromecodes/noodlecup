import { useMemo } from "react";
import { Activity, CircleAlert, CircleDot, LoaderCircle } from "lucide-react";
import type { ThreadRecord } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";

/**
 * Phase T9 D4 — compact agent monitoring strip.
 *
 * Threads grouped by the ONLY statuses the domain honestly reports
 * (`running` / `idle` / `error`): Working, Idle, Failed. A separate "blocked"
 * bucket would require per-thread pending-permission data the topbar does not
 * have, so it is intentionally NOT fabricated here. Quick jump links open the
 * thread in the main workspace.
 */
export function AgentMonitorStrip({
  threads,
  onOpenThread,
}: {
  threads: readonly ThreadRecord[];
  onOpenThread?: (threadId: string) => void;
}) {
  const groups = useMemo(() => {
    const working: ThreadRecord[] = [];
    const idle: ThreadRecord[] = [];
    const failed: ThreadRecord[] = [];
    for (const thread of threads) {
      if (thread.status === "running") working.push(thread);
      else if (thread.status === "error") failed.push(thread);
      else idle.push(thread);
    }
    return { working, idle, failed };
  }, [threads]);

  if (threads.length === 0) return null;

  const sections: Array<{
    key: "working" | "idle" | "failed";
    label: string;
    icon: typeof LoaderCircle;
    tone: string;
    spin?: boolean;
    threads: ThreadRecord[];
  }> = [
    { key: "working", label: "Working", icon: LoaderCircle, tone: "text-[var(--primary)]", spin: true, threads: groups.working },
    { key: "failed", label: "Failed", icon: CircleAlert, tone: "text-[var(--destructive-text)]", threads: groups.failed },
    { key: "idle", label: "Idle", icon: CircleDot, tone: "text-[var(--subtle-foreground)]", threads: groups.idle },
  ];

  return (
    <Popover>
      <PopoverTrigger
        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        title="Agent activity overview"
        aria-label={`Agent activity: ${groups.working.length} working, ${groups.failed.length} failed, ${groups.idle.length} idle`}
      >
        <Activity className="h-3.5 w-3.5" aria-hidden="true" />
        {groups.working.length > 0 ? (
          <span className="tabular-nums text-[var(--primary)]">{groups.working.length}</span>
        ) : null}
        {groups.failed.length > 0 ? (
          <span className="tabular-nums text-[var(--destructive-text)]">·{groups.failed.length}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-72 p-2">
        <div className="px-1.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
          Agent activity
        </div>
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {sections.map((section) => {
            const Icon = section.icon;
            return (
              <div key={section.key}>
                <div className={cn("flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-medium", section.tone)}>
                  <Icon className={cn("h-3 w-3", section.spin && section.threads.length > 0 && "animate-spin")} aria-hidden="true" />
                  <span>
                    {section.label} ({section.threads.length})
                  </span>
                </div>
                {section.threads.length === 0 ? (
                  <div className="px-1.5 py-0.5 text-[11px] text-[var(--subtle-foreground)]">None</div>
                ) : (
                  <ul className="space-y-0.5">
                    {section.threads.slice(0, 8).map((thread) => (
                      <li key={thread.id}>
                        <button
                          type="button"
                          disabled={!onOpenThread}
                          onClick={() => { if (onOpenThread) onOpenThread(thread.id); }}
                          className="w-full cursor-pointer truncate rounded-md px-1.5 py-1 text-left text-[11px] text-[var(--foreground)] transition hover:bg-[var(--state-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                          title={thread.title}
                        >
                          {thread.title}
                        </button>
                      </li>
                    ))}
                    {section.threads.length > 8 ? (
                      <li className="px-1.5 py-0.5 text-[10px] text-[var(--subtle-foreground)]">
                        +{section.threads.length - 8} more
                      </li>
                    ) : null}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}