import { useState } from "react";
import { Settings, SlidersHorizontal } from "lucide-react";
import type { NoodlecupModule, ModuleBadge } from "../modules/types.js";
import { cn } from "../lib/cn.js";
import { useHarnessUpdates } from "../state/useHarnessUpdates.js";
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
  /** Gear button: opens the `settings` module inside the 4-column shell. */
  onOpenSettings: () => void;
  onCustomizeRail: () => void;
  /** Layout direction: vertical desktop sidebar rail (default) or horizontal mobile bottom dock. */
  orientation?: "vertical" | "horizontal";
}

const railButtonClass =
  "relative inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

const horizontalRailButtonClass =
  "relative inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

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
 * Far-left mini activity rail body (the fixed-48px Module Column section
 * owns the right seam): the customizable icon-only module list with active
 * accent + badges in the middle (the `PanelLeft` Nav toggle lives in the
 * Module Column Top Bar), and a lower utility group pinned with `mt-auto`
 * above a hairline divider holding ONLY Customize (overflow popover of
 * hidden modules + Customize action) and Settings.
 *
 * Profile & Theme moved into Settings (blueprint §2.3); the Noodlecup logo
 * lives alone in the `h-11` Module Column footer bar
 * (`ModuleColumnLogoButton`, rendered by the shell's footer slot).
 */
export function ActivityRail({
  modules,
  hiddenModules = [],
  activeModuleId,
  onSelectModule,
  badges = {},
  showBadges = true,
  onOpenSettings,
  onCustomizeRail,
  orientation = "vertical",
}: ActivityRailProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const { totalAvailableUpdates } = useHarnessUpdates({ watchGlobal: true });
  const isHorizontal = orientation === "horizontal";
  const buttonSizeClass = isHorizontal ? horizontalRailButtonClass : railButtonClass;

  const openCustomize = () => {
    setOverflowOpen(false);
    onCustomizeRail();
  };

  return (
    <nav
      aria-label="Activity"
      className={
        isHorizontal
          ? "flex h-[52px] w-full items-center gap-1 bg-[var(--sidebar)] px-2"
          : "flex min-h-0 w-full flex-1 flex-col bg-[var(--sidebar)]"
      }
      onContextMenu={(e) => {
        e.preventDefault();
        onCustomizeRail();
      }}
    >
      {/* Top/middle (or left scrollable in horizontal mode) customizable module list */}
      <div
        className={
          isHorizontal
            ? "flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            : "flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-1 py-2"
        }
      >
        {modules.map((mod, index) => {
          const active = mod.id === activeModuleId;
          const badge = showBadges ? badges[mod.id] : null;
          const Icon = mod.icon;
          return (
            <div
              key={mod.id}
              className={
                isHorizontal
                  ? "relative flex h-full shrink-0 items-center"
                  : "relative flex w-full justify-center"
              }
            >
              {active ? (
                <span
                  className={
                    isHorizontal
                      ? "absolute bottom-0 left-1/2 h-0.5 w-5 -translate-x-1/2 rounded-full bg-[var(--primary)]"
                      : "absolute top-1/2 left-0 h-5 w-0.5 -translate-y-1/2 rounded-full bg-[var(--primary)]"
                  }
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
                  buttonSizeClass,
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
                        "absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full px-0.5 text-[9px] leading-none font-semibold tabular-nums",
                        isHorizontal ? "top-0.5 right-0.5" : "-top-0.5 -right-0.5",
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
                      className={cn(
                        "absolute h-1.5 w-1.5 rounded-full",
                        isHorizontal ? "top-1.5 right-1.5" : "top-0.5 right-0.5",
                        badgeToneClass(badge.tone),
                      )}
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

      {/* Lower (or right-pinned in horizontal mode) utility group: holds ONLY
          Customize (hidden-module overflow popover + Customize action) and the
          Settings gear. Profile & Theme live in Settings; the logo lives in
          the h-11 footer bar below the vertical rail. */}
      <div
        className={
          isHorizontal
            ? "ml-auto flex shrink-0 items-center gap-1 border-l border-[var(--border-hairline)] pl-1.5"
            : "mt-auto flex shrink-0 flex-col items-center gap-1 border-t border-[var(--border-hairline)] px-1 py-2"
        }
      >
        <Popover
          open={overflowOpen}
          onOpenChange={(next) => setOverflowOpen(next)}
        >
          <PopoverTrigger
            aria-label="Customize sidebar"
            title="Customize sidebar"
            className={cn(
              buttonSizeClass,
              "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              overflowOpen && "bg-[var(--state-active)] text-[var(--foreground)]",
            )}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
          </PopoverTrigger>
          <PopoverContent
            side={isHorizontal ? "top" : "right"}
            align="end"
            sideOffset={8}
            className="w-56 p-1"
          >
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

        {/* Gear: Settings module (Profile & Theme are sections inside it). */}
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label={
            totalAvailableUpdates > 0
              ? `Settings (${totalAvailableUpdates} ${totalAvailableUpdates === 1 ? "update" : "updates"} available)`
              : "Settings"
          }
          title={
            totalAvailableUpdates > 0
              ? `Settings — ${totalAvailableUpdates} ${totalAvailableUpdates === 1 ? "update" : "updates"} available`
              : "Settings (inside the 4-column shell)"
          }
          aria-current={activeModuleId === "settings" ? "page" : undefined}
          className={cn(
            buttonSizeClass,
            activeModuleId === "settings"
              ? "bg-[var(--state-active)] text-[var(--foreground)]"
              : "text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
          )}
        >
          <Settings className="h-4 w-4" aria-hidden />
          {showBadges && totalAvailableUpdates > 0 ? (
            <span
              className={cn(
                "pointer-events-none absolute h-2 w-2 rounded-full bg-[var(--warning)] ring-2 ring-[var(--sidebar)]",
                isHorizontal ? "top-2 right-2" : "top-1.5 right-1.5",
              )}
              aria-hidden="true"
            />
          ) : null}
        </button>
      </div>
    </nav>
  );
}

/**
 * The Module Column footer bar content (blueprint §2.3): ONLY the Noodlecup
 * logo, centered inside the shell's `h-11` footer bar with an active
 * highlight while the `about` module is open. Clicking opens the full-screen
 * 4-column About workspace — never a popup modal.
 */
export function ModuleColumnLogoButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Noodlecup — about"
      title="About Noodlecup"
      aria-current={active ? "page" : undefined}
      className={cn(
        "mx-auto inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        active ? "bg-[var(--state-active)]" : "hover:bg-[var(--state-hover)]",
      )}
    >
      <img src={noodlecupLogoUrl} alt="" className="h-6 w-6 rounded-md" draggable={false} />
    </button>
  );
}
