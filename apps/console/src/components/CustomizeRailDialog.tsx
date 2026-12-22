import { ArrowDown, ArrowUp, Plus, RotateCcw } from "lucide-react";
import type { NoodlecupModule } from "../modules/types.js";
import {
  defaultRailPrefs,
  hideModule,
  moveModule,
  normalizeRailPrefs,
  setShowBadges,
  setStartupModule,
  showModule,
  type RailPrefs,
} from "../lib/railPrefs.js";
import type { ThemeMode } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "./ui/dialog.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "./ui/select.js";

export interface CustomizeRailDialogProps {
  open: boolean;
  onClose: () => void;
  /** All registered modules (built-ins + plugins). */
  modules: NoodlecupModule[];
  prefs: RailPrefs;
  onChange: (next: RailPrefs) => void;
  onReset?: () => void;
  /** Accepted for symmetry with other dialogs; the rail owns theme on the shell. */
  theme?: ThemeMode;
}

function categoryLabel(category: NoodlecupModule["category"]): string {
  if (category === "core") return "Core";
  if (category === "plugin") return "Plugin";
  return "Built-in";
}

function ToggleSwitch({
  checked,
  disabled,
  onToggle,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "bg-[var(--primary)]" : "bg-[var(--state-hover)]",
      )}
    >
      <span
        className={cn(
          "inline-block h-4 w-4 rounded-full bg-[var(--primary-foreground)] transition-transform",
          checked ? "translate-x-4" : "translate-x-0.5 bg-[var(--muted-foreground)]",
        )}
        aria-hidden
      />
    </button>
  );
}

/**
 * Customize-modules dialog: reorder via ↑/↓, pin/unpin each module to the
 * rail (with the core guardrail), pick the startup module, toggle badges
 * globally, or reset to defaults. Every change flows through the pure
 * `railPrefs` helpers so persistence stays in one place.
 */
export function CustomizeRailDialog({
  open,
  onClose,
  modules,
  prefs,
  onChange,
  onReset,
}: CustomizeRailDialogProps) {
  const normalized = normalizeRailPrefs(prefs, modules);
  const hiddenSet = new Set(normalized.hidden);
  const byId = new Map(modules.map((m) => [m.id, m] as const));

  const visibleIds = normalized.order.filter((id) => byId.has(id) && !hiddenSet.has(id));
  const hiddenIds = normalized.order.filter((id) => byId.has(id) && hiddenSet.has(id));
  // Modules known to the registry but missing from order (defensive; normalize appends them).
  const trailingVisible = modules.filter((m) => !normalized.order.includes(m.id) && !hiddenSet.has(m.id)).map((m) => m.id);
  const trailingHidden = modules.filter((m) => !normalized.order.includes(m.id) && hiddenSet.has(m.id)).map((m) => m.id);

  const handleHide = (id: string) => onChange(hideModule(normalized, id, modules));
  const handleShow = (id: string) => onChange(showModule(normalized, id, modules));
  const handleMove = (id: string, direction: "up" | "down") => onChange(moveModule(normalized, id, direction, modules));
  const handleReset = () => {
    if (onReset) onReset();
    else onChange(defaultRailPrefs(modules));
  };

  const renderRow = (id: string, visible: boolean, canMove: boolean) => {
    const mod = byId.get(id);
    if (!mod) return null;
    const Icon = mod.icon;
    const pinned = visible && !mod.removable ? true : visible;
    return (
      <div
        key={id}
        className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2.5 py-2"
      >
        <div className="flex shrink-0 flex-col">
          <button
            type="button"
            disabled={!canMove}
            onClick={() => handleMove(id, "up")}
            aria-label={`Move ${mod.label} up`}
            title={`Move ${mod.label} up`}
            className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ArrowUp className="h-3 w-3" aria-hidden />
          </button>
          <button
            type="button"
            disabled={!canMove}
            onClick={() => handleMove(id, "down")}
            aria-label={`Move ${mod.label} down`}
            title={`Move ${mod.label} down`}
            className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ArrowDown className="h-3 w-3" aria-hidden />
          </button>
        </div>
        <Icon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-medium text-[var(--foreground)]">{mod.label}</span>
            <span className="shrink-0 rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--muted-foreground)]">
              {categoryLabel(mod.category)}
            </span>
          </div>
          <div className="truncate text-[11px] text-[var(--subtle-foreground)]">{mod.description}</div>
        </div>
        {visible ? (
          <ToggleSwitch
            checked={pinned}
            disabled={!mod.removable}
            onToggle={() => handleHide(id)}
            label={mod.removable ? `Hide ${mod.label} from rail` : `${mod.label} always stays on the rail`}
          />
        ) : (
          <Button variant="ghost" size="xs" onClick={() => handleShow(id)} aria-label={`Show ${mod.label} on rail`}>
            <Plus className="h-3 w-3" aria-hidden />
            <span>Show on rail</span>
          </Button>
        )}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="Customize sidebar" onClose={onClose} className="max-w-lg">
        <DialogDescription className="mb-3">
          Choose which modules stay on the mini rail, reorder them, and pick what opens on startup. At least one core module always stays visible.
        </DialogDescription>

        <h3 className="mb-1.5 text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
          Visible on Rail
        </h3>
        <div className="mb-4 space-y-1.5">
          {[...visibleIds, ...trailingVisible].map((id) => renderRow(id, true, true))}
          {visibleIds.length + trailingVisible.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted-foreground)]">
              No modules are visible on the rail.
            </div>
          ) : null}
        </div>

        <h3 className="mb-1.5 text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
          Hidden / Overflow
        </h3>
        <div className="mb-4 space-y-1.5">
          {[...hiddenIds, ...trailingHidden].map((id) => renderRow(id, false, false))}
          {hiddenIds.length + trailingHidden.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--subtle-foreground)]">
              Nothing hidden — every module is on the rail.
            </div>
          ) : null}
        </div>

        <div className="mb-3 flex items-center justify-between gap-3">
          <label htmlFor="rail-startup-module" className="text-xs font-medium text-[var(--foreground)]">
            Startup module
          </label>
          <Select
            value={normalized.startupModule}
            onValueChange={(value) => onChange(setStartupModule(normalized, value || "last", modules))}
            items={toSelectItems([
              { value: "last", label: "Last active" },
              ...modules.map((m) => ({ value: m.id, label: m.label })),
            ])}
          >
            <SelectTrigger id="rail-startup-module" aria-label="Startup module" className="max-w-[200px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modules.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[var(--foreground)]">Show badges</span>
          <ToggleSwitch
            checked={normalized.showBadges}
            onToggle={() => onChange(setShowBadges(normalized, !normalized.showBadges, modules))}
            label="Show module badges"
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
          <Button variant="ghost" size="sm" onClick={handleReset}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            <span>Reset to Defaults</span>
          </Button>
          <Button variant="default" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
