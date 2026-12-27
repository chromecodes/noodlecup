import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";
import { Switch } from "../ui/switch.js";
import { SettingsRow } from "./SettingsPrimitives.js";

/**
 * Reusable accessible `role="switch"` setting row (blueprint §Part 2.1):
 * wraps the shared `SettingsRow` layout so switches inherit the exact same
 * spacing and hierarchy as every other settings row — zero duplicated layout
 * markup, strict 3-tone OKLCH zinc tokens.
 */
export function SettingsSwitchRow({
  label,
  description,
  note,
  checked,
  onChange,
  disabled = false,
  className,
}: {
  label: string;
  description?: ReactNode;
  note?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SettingsRow
      title={label}
      description={description}
      meta={note ? <span className="block text-[11px] leading-relaxed text-[var(--subtle-foreground)]">{note}</span> : undefined}
      className={className}
      actions={
        <Switch checked={checked} onCheckedChange={onChange} ariaLabel={label} disabled={disabled} />
      }
    />
  );
}
