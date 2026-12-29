import { ListChecks } from "lucide-react";
import { AGENT_PLAYBOOK_TOPICS } from "../../../lib/uiGuideHarness.js";
import { CopyButton } from "../../CopyButton.js";
import { Badge } from "../../ui/badge.js";
import { Card } from "../../ui/card.js";

/** Agent Access & How-To: structured, copy-ready playbook topics. */
export function AgentPlaybookSection() {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Agent Access &amp; How-To</h2>
        <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          The structured playbook agents follow inside Noodlecup. Every tool name is verified against{" "}
          <span className="font-mono">apps/server/src/runtime/</span>; every card is copy-ready — hand the snippet
          straight to an agent or paste it into a thread.
        </p>
      </div>

      {AGENT_PLAYBOOK_TOPICS.map((topic) => (
        <Card key={topic.id} className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
              <ListChecks className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
              {topic.title}
            </h3>
            <CopyButton text={`${topic.title}\n\n${topic.summary}\n\n${topic.points.map((p) => `- ${p}`).join("\n")}\n\n${topic.snippet}`} label="Copy topic" showLabel />
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted-foreground)]">{topic.summary}</p>
          <ul className="mt-2.5 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
            {topic.points.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
          <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <Badge variant="muted">copy-ready</Badge>
              <CopyButton text={topic.snippet} label="Copy snippet" showLabel />
            </div>
            <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
              {topic.snippet}
            </pre>
          </div>
        </Card>
      ))}
    </div>
  );
}
