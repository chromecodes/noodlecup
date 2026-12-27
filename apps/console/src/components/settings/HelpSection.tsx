import { CircleHelp, Code, ExternalLink, FileText } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { CopyButton } from "../CopyButton.js";
import { SettingsGroup } from "./SettingsPrimitives.js";

const REPO_URL = "https://github.com/chromecodes/noodlecup";
const ISSUES_URL = `${REPO_URL}/issues`;

/** Local handover docs shipped with the repository (repo-relative paths). */
const LOCAL_DOCS = [
  { path: "docs/agent-history/README.md", description: "Agent history index" },
  { path: "docs/agent-history/handover-and-architecture.md", description: "Handover & architecture guide" },
] as const;

function LinkCard({
  href,
  icon: Icon,
  title,
  description,
}: {
  href: string;
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="flex items-start gap-2.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] p-4 transition hover:bg-[var(--state-hover)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm font-medium text-[var(--foreground)]">
          {title}
          <ExternalLink className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
        </div>
        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted-foreground)]">{href}</div>
        <p className="mt-1 text-xs text-[var(--muted-foreground)]">{description}</p>
      </div>
    </a>
  );
}

/** Help & Community: repository / issue links plus copyable local doc paths. */
export function HelpSection() {
  return (
    <div className="space-y-6">
      <SettingsGroup title="Community" description="Project home and feedback channels.">
        <div className="space-y-3 p-4">
          <LinkCard
            href={REPO_URL}
            icon={Code}
            title="Source Repository"
            description="Browse the source, read the docs, and follow along with development."
          />
          <LinkCard
            href={ISSUES_URL}
            icon={CircleHelp}
            title="Report an Issue"
            description="Found a bug or have a feature request? Open an issue on GitHub."
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Local Docs"
        description="Handover and architecture notes shipped with this checkout (paths relative to the repo root)."
      >
        {LOCAL_DOCS.map((doc) => (
          <div key={doc.path} className="flex items-center justify-between gap-3 px-4 py-3">
            <FileText className="h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[11px] text-[var(--foreground)]">{doc.path}</div>
              <div className="text-[11px] text-[var(--subtle-foreground)]">{doc.description}</div>
            </div>
            <CopyButton text={doc.path} label={`Copy path ${doc.path}`} className="shrink-0" />
          </div>
        ))}
      </SettingsGroup>
    </div>
  );
}
