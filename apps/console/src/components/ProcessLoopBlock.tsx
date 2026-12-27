import { useMemo, useState } from "react";
import { BarChart3, Check, ChevronDown, ChevronRight, ShieldAlert, X } from "lucide-react";
import { formatDuration, groupStepsIntoPhases, type ProcessPhase } from "../lib/processFormat.js";
import type { ProcessStep } from "../lib/timeline.js";
import { cn } from "../lib/cn.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";
import type { OpenFileInPanelHandler, OpenInAppHandler } from "./FileReferenceLink.js";
import { ThoughtBlock } from "./ThoughtBlock.js";
import { ToolRow } from "./ToolRow.js";

type ProcessLoopItem = {
  kind: "process_loop";
  key: string;
  steps: ProcessStep[];
  streaming: boolean;
  thoughtCount: number;
  toolCount: number;
  errorCount: number;
  durationMs?: number;
  seq?: number;
  upToSeq?: number;
  startedAt?: number;
  endedAt?: number;
};

function PermissionStepRow({ item }: { item: Extract<ProcessStep, { kind: "permission" }> }) {
  const [open, setOpen] = useState(false);
  const allowed = item.decision === "allow";

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="px-1 py-0.5 text-[13px] text-[var(--subtle-foreground)] hover:text-[var(--foreground)]">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 opacity-60" />
        <span className="min-w-0 truncate text-[var(--muted-foreground)]">{item.title}</span>
        <span className={cn("inline-flex shrink-0 items-center gap-0.5 text-[11px]", allowed ? "text-[var(--muted-foreground)]" : "text-[var(--destructive-text)]")}>
          {allowed ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
          {allowed ? "allowed" : "denied"}
        </span>
      </CollapsibleTrigger>
      {item.description ? (
        <CollapsibleContent className="ml-2 border-l border-[var(--border-hairline)] py-1 pl-3 text-xs text-[var(--muted-foreground)]">
          {item.description}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

function PhaseSection({
  phase,
  onOpenFileInPanel,
  onOpenFileReference,
}: {
  phase: ProcessPhase;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (phase.streaming || phase.errorCount > 0);

  return (
    <div>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[13px] transition hover:bg-[var(--state-hover)]"
      >
        <span className={cn("min-w-0 truncate", phase.streaming ? "nc-shimmer-text" : "text-[var(--muted-foreground)]")}>
          {phase.summary}
        </span>
        {phase.errorCount > 0 ? (
          <span className="shrink-0 text-[11.5px] text-[var(--subtle-foreground)]">
            {phase.errorCount} error{phase.errorCount === 1 ? "" : "s"}
          </span>
        ) : null}
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)] opacity-70" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)] opacity-70" />
        )}
      </button>
      {open ? (
        <div className="mt-0.5 space-y-0.5 pl-2">
          {phase.steps.map((step) => {
            switch (step.kind) {
              case "thinking":
                return <ThoughtBlock key={step.key} text={step.text} streaming={step.streaming} forceOpen={false} />;
              case "tool":
                return (
                  <ToolRow
                    key={step.key}
                    item={step}
                    {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
                    {...(onOpenFileReference ? { onOpenFileReference } : {})}
                  />
                );
              case "permission":
                return <PermissionStepRow key={step.key} item={step} />;
            }
          })}
        </div>
      ) : null}
    </div>
  );
}

/**
 * BB-style borderless collapsible execution loop:
 * quiet `Worked` / shimmering `Working…` header with a thin vertical hairline
 * rail containing collapsible natural-language phase summaries and individual
 * single-line step rows.
 */
export function ProcessLoopBlock({
  item,
  onAnalyze,
  onOpenFileInPanel,
  onOpenFileReference,
}: {
  item: ProcessLoopItem;
  onAnalyze?: () => void;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? item.streaming;
  const phases = useMemo(() => groupStepsIntoPhases(item.steps), [item.steps]);
  const dur = item.durationMs !== undefined ? formatDuration(item.durationMs) : "";

  return (
    <div className="group/loop relative">
      {onAnalyze ? (
        <button
          type="button"
          title="Analyze loop"
          aria-label="Analyze loop"
          className="absolute -top-0.5 right-1 cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--popover)] p-1 text-[var(--muted-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] group-hover/loop:opacity-100"
          onClick={(e) => { e.stopPropagation(); onAnalyze(); }}
        >
          <BarChart3 className="h-3.5 w-3.5" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[13px] transition hover:bg-[var(--state-hover)]"
      >
        <span className={cn(item.streaming ? "nc-shimmer-text" : "text-[var(--subtle-foreground)]")}>
          {item.streaming ? "Working…" : dur ? `Worked for ${dur}` : "Worked"}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)] opacity-70" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)] opacity-70" />
        )}
      </button>
      {open ? (
        <div className="ml-1.5 mt-1 space-y-1.5 border-l border-[var(--border-hairline)] pl-3">
          {phases.map((phase) => (
            <PhaseSection
              key={phase.key}
              phase={phase}
              {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
              {...(onOpenFileReference ? { onOpenFileReference } : {})}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
