import type { ReactNode } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { ChevronDown, KeySquare, LogIn, MoreVertical, RefreshCw, Trash2 } from "lucide-react";
import { cn } from "../../../lib/cn.js";
import { quotaChip, statusBadgeMeta } from "../../../lib/providerGroups.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { StatusDot } from "../../StatusDot.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/menu.js";

export interface ProviderRowActions {
  onRefresh: (profile: ProfileRecord) => void;
  /** oauth_cli profiles → `SigninDialog` (G6: replaces the dead-end Re-auth message). */
  onSignIn: (profile: ProfileRecord) => void;
  /** api_key profiles → expand the detail inspector (write-only key block lives there). */
  onUpdateKey: (profile: ProfileRecord) => void;
  onDelete: (profile: ProfileRecord) => void;
}

/**
 * Collapsed provider row (blueprint §2.2): StatusDot + ProviderIcon + name +
 * status Badge, cleaned dot-joined meta line with an honest quota chip, a
 * per-row Refresh icon button (`aria-busy`), a kebab `Menu` (monochrome
 * lucide items), and a whole-header expand toggle with `aria-expanded`
 * (G14). The env-var and model Selects live in the detail, not here (G3).
 */
export function ProviderInstanceRow({
  profile,
  expanded,
  refreshing,
  hasActiveLogin,
  actions,
  onToggle,
  children,
}: {
  profile: ProfileRecord;
  expanded: boolean;
  refreshing: boolean;
  /** True when a resumable sign-in is running for this profile (V6 "Continue sign-in"). */
  hasActiveLogin: boolean;
  actions: ProviderRowActions;
  onToggle: () => void;
  /** Expanded detail inspector — rendered inside the card below the header. */
  children?: ReactNode;
}) {
  const status = statusBadgeMeta(profile.status);
  const metaParts = [
    profile.authMethod === "api_key" ? profile.envVarName ?? null : null,
    profile.accountLabel ?? null,
    profile.planLabel ?? null,
    quotaChip(profile),
    profile.defaultModel ?? null,
  ].filter((part): part is string => Boolean(part));

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={`provider-detail-${profile.id}`}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          <StatusDot status={profile.status === "ready" ? "idle" : profile.status === "error" ? "error" : "running"} />
          <ProviderIcon harnessId={profile.harnessId} className="h-3.5 w-3.5" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium text-[var(--foreground)]">{profile.name}</span>
              <Badge variant={status.variant}>{status.label}</Badge>
            </span>
            {metaParts.length > 0 ? (
              <span className="block truncate text-xs text-[var(--muted-foreground)]">{metaParts.join(" · ")}</span>
            ) : (
              <span className="block truncate text-xs text-[var(--subtle-foreground)]">No discovery data yet</span>
            )}
          </span>
          <ChevronDown
            className={cn(
              "h-4 w-4 shrink-0 text-[var(--subtle-foreground)] transition-transform",
              expanded && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Refresh ${profile.name}`}
          title="Refresh & discover"
          disabled={refreshing}
          aria-busy={refreshing || undefined}
          onClick={() => actions.onRefresh(profile)}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} aria-hidden="true" />
        </Button>
        <Menu>
          <MenuTrigger
            aria-label={`Actions for ${profile.name}`}
            title={`Actions for ${profile.name}`}
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            <MoreVertical className="h-4 w-4" aria-hidden="true" />
          </MenuTrigger>
          <MenuContent side="bottom" align="end">
            {profile.authMethod === "oauth_cli" ? (
              <MenuItem onClick={() => actions.onSignIn(profile)}>
                <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {hasActiveLogin ? "Continue sign-in" : "Sign in / Re-authenticate"}
              </MenuItem>
            ) : (
              <MenuItem onClick={() => actions.onUpdateKey(profile)}>
                <KeySquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Update API key…
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem className="text-[var(--destructive-text)]" onClick={() => actions.onDelete(profile)}>
              <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Remove…
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {expanded ? (
        <div id={`provider-detail-${profile.id}`}>{children}</div>
      ) : null}
    </Card>
  );
}