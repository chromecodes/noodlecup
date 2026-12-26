import type { ProfileRecord } from "@noodlecup/domain";
import { cn } from "../../../lib/cn.js";
import { statusBadgeMeta, type StatusBadgeMeta } from "../../../lib/providerGroups.js";

/**
 * Status-dot tone per status vocabulary variant (blueprint §2.9): honest
 * `--success` / `--warning` / `--destructive` tokens only — `rate_limited`
 * reads as warning, never as a healthy green (the thread-oriented
 * `StatusDot` has no provider vocabulary, so the row owns its dot).
 */
const DOT_CLASS: Record<StatusBadgeMeta["variant"], string> = {
  success: "bg-[var(--success)]",
  warning: "bg-[var(--warning)]",
  destructive: "bg-[var(--destructive)]",
  muted: "bg-[var(--subtle-foreground)]",
};

/**
 * Compact master-list account row (blueprint §2.9): status dot + profile
 * name + one scannable secondary line (`accountLabel`/`envVarName` +
 * `defaultModel`). Clicking selects the profile in the right detail pane —
 * no accordion expansion, no inline controls (all actions live in the
 * detail inspector). Selected rows get `--surface-selected` + a subtle left
 * accent bar and `aria-current`.
 */
export function ProviderInstanceRow({
  profile,
  selected,
  onSelect,
}: {
  profile: ProfileRecord;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = statusBadgeMeta(profile.status);
  const secondary = [
    profile.accountLabel ?? (profile.authMethod === "api_key" ? profile.envVarName ?? null : null),
    profile.defaultModel ?? null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  return (
    <li>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className={cn(
          "relative flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pl-2.5 pr-2 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          selected ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
        )}
      >
        {selected ? (
          <span
            className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-[var(--primary)]"
            aria-hidden="true"
          />
        ) : null}
        <span
          className={cn("h-2 w-2 shrink-0 rounded-full", DOT_CLASS[status.variant])}
          title={status.label}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-[var(--foreground)]">{profile.name}</span>
          {secondary ? (
            <span className="block truncate text-[11px] text-[var(--muted-foreground)]">{secondary}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}