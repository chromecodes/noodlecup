import { useState, type ReactNode } from "react";
import { PaintBucket } from "lucide-react";
import { NOTE_COLORS, noteTintVar, type NoteColor } from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover.js";

/**
 * Keep-style note color picker (blueprint §5): a popover of translucent
 * OKLCH swatches driven entirely by the `--note-tint-*` tokens, so every
 * tint is theme-aware with zero hardcoded hex. Shared by the quick-capture
 * composer, note cards, and the full editor dialog.
 */

const COLOR_LABELS: Record<NoteColor, string> = {
  default: "Default",
  coral: "Coral",
  sunrise: "Sunrise",
  sand: "Sand",
  mint: "Mint",
  sage: "Sage",
  storm: "Storm",
  dusk: "Dusk",
};

export function NoteColorSwatch({
  color,
  selected,
  onSelect,
  className,
}: {
  color: NoteColor;
  selected: boolean;
  onSelect: (color: NoteColor) => void;
  className?: string;
}) {
  const isDefault = color === "default";
  return (
    <button
      type="button"
      title={COLOR_LABELS[color]}
      aria-label={`${COLOR_LABELS[color]} note color`}
      aria-pressed={selected}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(color);
      }}
      className={cn(
        "h-6 w-6 cursor-pointer rounded-full border transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        selected ? "border-[var(--ring)] ring-2 ring-[var(--ring)] ring-offset-1 ring-offset-[var(--popover)]" : "border-[var(--border)]",
        className,
      )}
      style={
        isDefault
          ? {
              // Default = no tint: neutral surface with a diagonal hairline.
              backgroundColor: "var(--surface-recessed)",
              backgroundImage:
                "linear-gradient(135deg, transparent 46%, var(--border) 46%, var(--border) 54%, transparent 54%)",
            }
          : { backgroundColor: noteTintVar(color) }
      }
    />
  );
}

export function NoteColorPalette({
  color,
  onChange,
  onColorChange,
  side = "top",
  align = "start",
  triggerLabel = "Note color",
  trigger,
}: {
  color: NoteColor;
  /** Fires immediately (e.g. card patch); callers close the popover themselves. */
  onChange?: (color: NoteColor) => void;
  onColorChange?: (color: NoteColor) => void;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  triggerLabel?: string;
  /** Custom trigger element content; defaults to a paint-bucket icon button. */
  trigger?: ReactNode;
}) {
  const select = onChange ?? onColorChange;
  // Keep-style behavior: the palette closes once a tint is chosen.
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={triggerLabel}
        title={triggerLabel}
        aria-expanded={open}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        onClick={(e) => e.stopPropagation()}
      >
        {trigger ?? <PaintBucket className="h-3.5 w-3.5" aria-hidden />}
      </PopoverTrigger>
      <PopoverContent side={side} align={align} className="p-2">
        <div
          className="grid grid-cols-4 gap-1.5"
          onClick={(e) => e.stopPropagation()}
          role="group"
          aria-label="Note color"
        >
          {NOTE_COLORS.map((c) => (
            <NoteColorSwatch
              key={c}
              color={c}
              selected={c === color}
              onSelect={(next) => {
                select?.(next);
                setOpen(false);
              }}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
