import { useEffect, useMemo, useState } from "react";
import { Star } from "lucide-react";
import {
  RATING_TASK_KINDS,
  RATING_TASK_KIND_LABELS,
  type ModelRatingRecord,
  type RatingTaskKind,
} from "@noodlecup/domain";
import { api } from "../api.js";
import { cn } from "../lib/cn.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "./ui/select.js";

const TASK_KIND_OPTIONS = [
  { value: "", label: "Task kind (optional)" },
  ...RATING_TASK_KINDS.map((k) => ({ value: k, label: RATING_TASK_KIND_LABELS[k] })),
] as const;

export interface TaskRatingControlProps {
  threadId: string;
  /** `null` for a whole-thread rating, or the assistant turn sequence number. */
  turnSeq: number | null;
  /** Already-loaded rating for this `(threadId, turnSeq)`, when known. */
  initialRating?: ModelRatingRecord | null;
  /** Called whenever a rating is saved or cleared. */
  onChange?: (rating: ModelRatingRecord | null) => void;
  /** Renders slightly tighter inside menus. */
  compact?: boolean;
  className?: string;
}

/**
 * Calm, monochrome 1–5 rating pill & inline editor
 * (docs/thread-rating-feedback-loop-blueprint.md §5.2).
 *
 * Strict 3-tone OKLCH zinc tokens, zero hardcoded hex colors, zero native
 * `<select>`, zero `alert()`/`confirm()`.
 */
export function TaskRatingControl({
  threadId,
  turnSeq,
  initialRating = null,
  onChange,
  compact = false,
  className,
}: TaskRatingControlProps) {
  const [saved, setSaved] = useState<ModelRatingRecord | null>(initialRating);
  const [open, setOpen] = useState(false);
  const [draftRating, setDraftRating] = useState<number>(initialRating?.rating ?? 0);
  const [draftTaskKind, setDraftTaskKind] = useState<RatingTaskKind | "">(initialRating?.taskKind ?? "");
  const [draftNote, setDraftNote] = useState<string>(initialRating?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSaved(initialRating ?? null);
    if (!open) {
      setDraftRating(initialRating?.rating ?? 0);
      setDraftTaskKind(initialRating?.taskKind ?? "");
      setDraftNote(initialRating?.note ?? "");
    }
  }, [initialRating, open]);

  const selectItems = useMemo(() => toSelectItems(TASK_KIND_OPTIONS), []);

  const handleToggle = () => {
    setError(null);
    if (!open) {
      setDraftRating(saved?.rating ?? 0);
      setDraftTaskKind(saved?.taskKind ?? "");
      setDraftNote(saved?.note ?? "");
    }
    setOpen((prev) => !prev);
  };

  const handleSave = async () => {
    if (draftRating < 1 || draftRating > 5) {
      setError("Select a rating from 1 to 5.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api.upsertThreadRating(threadId, {
        rating: draftRating,
        turnSeq,
        taskKind: draftTaskKind === "" ? null : draftTaskKind,
        note: draftNote.trim() === "" ? null : draftNote.trim(),
      });
      setSaved(res.rating);
      onChange?.(res.rating);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save rating.");
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (!saved) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteThreadRating(threadId, saved.id);
      setSaved(null);
      setDraftRating(0);
      setDraftTaskKind("");
      setDraftNote("");
      onChange?.(null);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not clear rating.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn("inline-flex flex-col items-start gap-1.5", className)}>
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        aria-label={saved ? `Update rating (${saved.rating} of 5)` : "Rate this output"}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2 py-1 text-[11.5px]",
          saved && "border-[var(--border)] text-[var(--foreground)]",
        )}
      >
        <Star
          className={cn(
            "h-3 w-3 shrink-0",
            saved ? "fill-[var(--warning)] text-[var(--warning)]" : "text-[var(--muted-foreground)]",
          )}
          aria-hidden
        />
        <span className="tabular-nums">{saved ? `${saved.rating}/5` : "Rate"}</span>
      </button>

      {open ? (
        <div
          data-noodlecup-overlay
          className={cn(
            "flex w-[240px] flex-col gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-2.5 text-xs text-[var(--foreground)] shadow-lg",
            compact && "w-full",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
              {turnSeq === null ? "Rate thread" : "Rate turn"}
            </span>
            <div className="flex items-center gap-0.5" role="group" aria-label="Star rating">
              {[1, 2, 3, 4, 5].map((value) => {
                const active = value <= draftRating;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-label={`Rate ${value} of 5`}
                    aria-pressed={draftRating === value}
                    onClick={() => {
                      setDraftRating(value);
                      setError(null);
                    }}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded transition hover:bg-[var(--state-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  >
                    <Star
                      className={cn(
                        "h-3.5 w-3.5",
                        active ? "fill-[var(--warning)] text-[var(--warning)]" : "text-[var(--subtle-foreground)]",
                      )}
                      aria-hidden
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <Select
            value={draftTaskKind}
            items={selectItems}
            onValueChange={(next) => {
              if (typeof next === "string") setDraftTaskKind(next as RatingTaskKind | "");
            }}
          >
            <SelectTrigger aria-label="Task kind" className="h-7 text-[11.5px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TASK_KIND_OPTIONS.map((opt) => (
                <SelectItem key={opt.value || "none"} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Input
            value={draftNote}
            maxLength={500}
            onChange={(e) => setDraftNote(e.target.value)}
            placeholder="Short note (optional)"
            aria-label="Rating note"
            className="h-7 text-[11.5px]"
          />

          {error ? (
            <div role="alert" className="text-[11px] text-[var(--destructive-text)]">
              {error}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            {saved ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[11px] text-[var(--muted-foreground)]"
                disabled={saving}
                onClick={() => void handleClear()}
              >
                Clear
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={saving}
                onClick={() => {
                  setError(null);
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-7 px-2.5 text-[11px]"
                disabled={saving || draftRating < 1}
                onClick={() => void handleSave()}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
