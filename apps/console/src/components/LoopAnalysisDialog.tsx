import { CopyButton } from "./CopyButton.js";
import { Dialog, DialogContent } from "./ui/dialog.js";
import { formatDuration } from "../lib/processFormat.js";
import { formatTokens } from "../lib/format.js";
import { formatLoopAnalysisMarkdown, type LoopAnalysis } from "../lib/loopAnalysis.js";
import { cn } from "../lib/cn.js";

export interface LoopAnalysisDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  analysis: LoopAnalysis | null;
  /** Optional: insert a critique prompt into the composer (wired by the parent). */
  onAskAI?: (prompt: string) => void;
}

function Bar({ segments }: { segments: { label: string; value: number; color: string }[] }) {
  const total = segments.reduce((n, s) => n + s.value, 0);
  if (total === 0) return <div className="text-xs text-[var(--muted-foreground)]">No steps</div>;
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full border border-[var(--border-hairline)]" role="img" aria-label={segments.map((s) => `${s.label} ${s.value}`).join(", ")}>
        {segments.filter((s) => s.value > 0).map((s) => (
          <div key={s.label} title={`${s.label}: ${s.value}`} style={{ width: `${(s.value / total) * 100}%`, background: s.color }} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
        {segments.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
            {s.label} {s.value}
          </span>
        ))}
      </div>
    </div>
  );
}

export function LoopAnalysisDialog({ open, onOpenChange, analysis, onAskAI }: LoopAnalysisDialogProps) {
  const markdown = analysis ? formatLoopAnalysisMarkdown(analysis) : "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title="Loop analysis" onClose={() => onOpenChange(false)}>
          {!analysis ? (
            <div className="text-sm text-[var(--muted-foreground)]">No loop to analyze.</div>
          ) : (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {[
                  ["Steps", String(analysis.totalSteps)],
                  ["Tool calls", String(analysis.toolCalls)],
                  ["Errors", String(analysis.errorCount)],
                  ["Duration", analysis.durationMs !== null ? formatDuration(analysis.durationMs) : "—"],
                  ["Est. tokens", `~${formatTokens(analysis.estimatedTokens)}`],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-center">
                    <div className="text-base font-semibold">{value}</div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">{label}</div>
                  </div>
                ))}
              </div>

              <section>
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Step breakdown</h3>
                <Bar segments={[
                  { label: "Reads", value: analysis.breakdown.reads, color: "var(--chart-primary)" },
                  { label: "Lists", value: analysis.breakdown.lists, color: "var(--chart-file-accent)" },
                  { label: "Searches", value: analysis.breakdown.searches, color: "var(--chart-success)" },
                  { label: "Commands", value: analysis.breakdown.commands, color: "var(--chart-warning)" },
                  { label: "Edits", value: analysis.breakdown.edits, color: "color-mix(in oklch, var(--chart-primary) 55%, var(--chart-success))" },
                  { label: "Thoughts", value: analysis.breakdown.thoughts, color: "var(--chart-muted)" },
                  { label: "Approvals", value: analysis.breakdown.approvals, color: "var(--subtle-foreground)" },
                  ...(analysis.breakdown.other > 0 ? [{ label: "Other", value: analysis.breakdown.other, color: "var(--border)" }] : []),
                ]} />
              </section>

              <section>
                <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Token composition (estimated)</h3>
                <Bar segments={[
                  { label: "Thinking", value: analysis.tokenComposition.thinking, color: "var(--chart-primary)" },
                  { label: "Tool inputs", value: analysis.tokenComposition.toolInputs, color: "var(--chart-file-accent)" },
                  { label: "Tool outputs", value: analysis.tokenComposition.toolOutputs, color: "var(--chart-success)" },
                  { label: "Assistant reply", value: analysis.tokenComposition.assistantReply, color: "var(--chart-warning)" },
                ]} />
                <div className="mt-1 text-[11px] text-[var(--subtle-foreground)]">~4 chars per token — estimates, not harness-reported usage.</div>
              </section>

              {analysis.filesTouched.length > 0 ? (
                <section>
                  <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Files touched</h3>
                  <ul className="space-y-1">
                    {analysis.filesTouched.map((f) => (
                      <li key={f.path} className="flex items-center gap-2 font-mono text-xs">
                        <span className="min-w-0 flex-1 truncate">{f.path}</span>
                        <span className={cn("rounded border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]", f.status === "failed" && "text-[var(--destructive-text)]", f.status === "edited" && "text-[var(--success)]")}>{f.status}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {analysis.errors.length > 0 ? (
                <section>
                  <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Errors</h3>
                  <ul className="space-y-1.5">
                    {analysis.errors.map((e, i) => (
                      <li key={i} className="rounded-[var(--radius)] border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2.5 py-1.5 text-xs">
                        <span className="font-mono">{e.tool} {e.target}</span>
                        <div className="mt-0.5 text-[var(--destructive-text)]">{e.error}</div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <CopyButton text={markdown} label="Copy Analysis (MD)" showLabel className="px-2.5 py-1.5" />
                {onAskAI ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                    onClick={() => onAskAI(`Please critique this agent loop and suggest bottlenecks:\n\n${markdown}`)}
                  >
                    Ask AI to critique this loop
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
