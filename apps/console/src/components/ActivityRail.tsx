import { useState } from "react";
import { Ellipsis, Moon, Settings, SlidersHorizontal, Sun, User } from "lucide-react";
import type { ProfileRecord } from "@noodlecup/domain";
import type { NoodlecupModule, ModuleBadge } from "../modules/types.js";
import type { ThemeMode } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
// Exact Noodlecup logo (same asset the MV3 extension ships); Vite bundles it
// from the workspace root so the rail mark never drifts from the brand icon.
import noodlecupLogoUrl from "../../../extension/assets/icon128.png";

export interface ActivityRailProps {
  /** Visible modules in rail order (hidden modules live in the overflow). */
  modules: NoodlecupModule[];
  hiddenModules?: NoodlecupModule[];
  activeModuleId: string;
  onSelectModule: (id: string) => void;
  /** Precomputed per-module badges (from each module's `getBadge`). */
  badges?: Record<string, ModuleBadge | null>;
  showBadges?: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  /** Open Settings → Providers (gear button) / profile popover actions. */
  onOpenProviders: () => void;
  onCustomizeRail: () => void;
  /** Provider profiles feeding the compact profile popover (count + ready label). */
  profiles?: ProfileRecord[];
  /** Open the in-app landing page overlay (bottom-most logo button). */
  onOpenLanding: () => void;
}

const railButtonClass =
  "relative inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

function badgeToneClass(tone: ModuleBadge["tone"]): string {
  switch (tone) {
    case "destructive":
      return "bg-[var(--destructive)] text-[var(--destructive-foreground)]";
    case "attention":
    case "warning":
      return "bg-[var(--warning)] text-[var(--foreground)]";
    case "neutral":
      return "bg-[var(--muted)] text-[var(--muted-foreground)]";
    case "primary":
    default:
      return "bg-[var(--primary)] text-[var(--primary-foreground)]";
  }
}

/**
 * Far-left mini activity rail (fixed `w-12`, zinc-900 chrome): the
 * customizable icon-only module list with active accent + badges in the
 * middle (the `PanelLeft` Nav toggle lives in the Module Column Top Bar),
 * and the bottom-pinned utilities in strict order — overflow, theme,
 * Profile (`User`, compact popover) → Gear (`Settings`) → Noodlecup logo
 * (opens the in-app landing page) as the bottom-most button.
 */
export function ActivityRail({
  modules,
  hiddenModules = [],
  activeModuleId,
  onSelectModule,
  badges = {},
  showBadges = true,
  theme,
  onToggleTheme,
  onOpenProviders,
  onCustomizeRail,
  profiles = [],
  onOpenLanding,
}: ActivityRailProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const openCustomize = () => {
    setOverflowOpen(false);
    onCustomizeRail();
  };

  const readyProfiles = profiles.filter((p) => p.status === "ready");
  const profileSummary =
    profiles.length === 0
      ? "No provider accounts yet — add one to get started."
      : readyProfiles.length > 0
        ? `${readyProfiles.length} of ${profiles.length} provider${profiles.length === 1 ? "" : "s"} signed in${
            readyProfiles[0]?.accountLabel ? ` (${readyProfiles[0].accountLabel})` : ""
          }.`
        : `${profiles.length} provider${profiles.length === 1 ? "" : "s"} need${profiles.length === 1 ? "s" : ""} sign-in.`;

  return (
    <nav
      aria-label="Activity"
      className="flex w-12 shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)]"
      onContextMenu={(e) => {
        e.preventDefault();
        onCustomizeRail();
      }}
    >
      {/* Middle scrollable customizable module list */}
      <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5 py-2">
        {modules.map((mod, index) => {
          const active = mod.id === activeModuleId;
          const badge = showBadges ? badges[mod.id] : null;
          const Icon = mod.icon;
          return (
            <div key={mod.id} className="relative flex w-full justify-center">
              {active ? (
                <span
                  className="absolute top-1/2 left-0 h-5 w-0.5 -translate-y-1/2 rounded-full bg-[var(--primary)]"
                  aria-hidden
                />
              ) : null}
              <button
                type="button"
                onClick={() => onSelectModule(mod.id)}
                aria-label={mod.label}
                aria-current={active ? "page" : undefined}
                title={`${mod.label} (⌘${index + 1})`}
                className={cn(
                  railButtonClass,
                  active
                    ? "bg-[var(--state-active)] text-[var(--foreground)]"
                    : "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {badge ? (
                  badge.kind === "count" ? (
                    <span
                      className={cn(
                        "absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-0.5 text-[9px] leading-none font-semibold tabular-nums",
                        badgeToneClass(badge.tone),
                      )}
                      role="img"
                      aria-label={badge.label}
                      title={badge.label}
                    >
                      {badge.value !== undefined && badge.value > 99 ? "99+" : badge.value}
                    </span>
                  ) : (
                    <span
                      className={cn("absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full", badgeToneClass(badge.tone))}
                      role="img"
                      aria-label={badge.label}
                      title={badge.label}
                    />
                  )
                ) : null}
              </button>
            </div>
          );
        })}
      </div>

      {/* Bottom pinned utilities. Bottom-up the last three are strictly
          Profile → Gear → Logo; theme sits neatly above Profile. */}
      <div className="flex flex-col items-center gap-1 px-1.5 py-2">
        <Popover
          open={overflowOpen}
          onOpenChange={(next) => setOverflowOpen(next)}
        >
          <PopoverTrigger
            aria-label="More modules"
            title="More modules"
            className={cn(
              railButtonClass,
              "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              overflowOpen && "bg-[var(--state-active)] text-[var(--foreground)]",
            )}
          >
            <Ellipsis className="h-4 w-4" aria-hidden />
          </PopoverTrigger>
          <PopoverContent side="right" align="end" sideOffset={8} className="w-56 p-1">
            {hiddenModules.length > 0 ? (
              <>
                {hiddenModules.map((mod) => {
                  const Icon = mod.icon;
                  const badge = showBadges ? badges[mod.id] : null;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => {
                        setOverflowOpen(false);
                        onSelectModule(mod.id);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--foreground)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    >
                      <Icon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{mod.label}</span>
                      {badge ? (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                            badgeToneClass(badge.tone),
                          )}
                        >
                          {badge.kind === "count" ? badge.value : "•"}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                <div className="my-1 border-t border-[var(--border-hairline)]" aria-hidden />
              </>
            ) : (
              <div className="px-2.5 py-2 text-[11px] text-[var(--subtle-foreground)]">No hidden modules</div>
            )}
            <button
              type="button"
              onClick={openCustomize}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--foreground)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
              <span>Customize sidebar…</span>
            </button>
          </PopoverContent>
        </Popover>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Toggle color theme"
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          className={cn(
            railButtonClass,
            "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
          )}
        >
          {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
        </button>

        {/* Profile: compact popover with provider status + quick link. */}
        <Popover
          open={profileOpen}
          onOpenChange={(next) => setProfileOpen(next)}
        >
          <PopoverTrigger
            aria-label="Profile"
            title="Profile"
            className={cn(
              railButtonClass,
              "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              profileOpen && "bg-[var(--state-active)] text-[var(--foreground)]",
            )}
          >
            <User className="h-4 w-4" aria-hidden />
          </PopoverTrigger>
          <PopoverContent side="right" align="end" sideOffset={8} className="w-56 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
              <User className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
              <span>Profile</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted-foreground)]">{profileSummary}</p>
            <button
              type="button"
              onClick={() => {
                setProfileOpen(false);
                onOpenProviders();
              }}
              className="mt-3 flex w-full cursor-pointer items-center gap-2.5 rounded-lg bg-[var(--state-hover)] px-2.5 py-2 text-left text-xs text-[var(--foreground)] transition outline-none hover:bg-[var(--state-active)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <Settings className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
              <span>Providers &amp; Accounts</span>
            </button>
          </PopoverContent>
        </Popover>

        {/* Gear: Settings module. */}
        <button
          type="button"
          onClick={onOpenProviders}
          aria-label="Settings"
          title="Settings (inside the 4-column shell)"
          aria-current={activeModuleId === "settings" ? "page" : undefined}
          className={cn(
            railButtonClass,
            activeModuleId === "settings"
              ? "bg-[var(--state-active)] text-[var(--foreground)]"
              : "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
          )}
        >
          <Settings className="h-4 w-4" aria-hidden />
        </button>

        {/* Bottom-most: Noodlecup logo opens the in-app landing page. */}
        <button
          type="button"
          onClick={onOpenLanding}
          aria-label="Noodlecup — about"
          title="About Noodlecup"
          className={cn(railButtonClass, "hover:bg-[var(--state-hover)]")}
        >
          <img src={noodlecupLogoUrl} alt="" className="h-6 w-6 rounded-md" draggable={false} />
        </button>
      </div>
    </nav>
  );
}
