import { useEffect, useState } from "react";
import type { NotificationLevel, ThreadRecord } from "@noodlecup/domain";
import { Bell, BellOff, BellRing } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { formatMobileApiError, mobileApi } from "../../lib/mobileApi.js";
import { requestNotificationPermission } from "../../lib/notifications.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const LEVEL_OPTIONS: ReadonlyArray<{ value: NotificationLevel; label: string }> = [
  { value: "inherit", label: "Inherit" },
  { value: "all", label: "All" },
  { value: "input-only", label: "Input only" },
  { value: "muted", label: "Muted" },
];

const LEVEL_ITEMS = toSelectItems(LEVEL_OPTIONS);

function LevelIcon({ level, className }: { level: NotificationLevel; className?: string }) {
  if (level === "muted") return <BellOff className={className} aria-hidden="true" />;
  if (level === "all") return <BellRing className={className} aria-hidden="true" />;
  return <Bell className={className} aria-hidden="true" />;
}

export interface ThreadNotificationSelectProps {
  thread: Pick<ThreadRecord, "id" | "notificationLevel">;
  onChanged?: (level: NotificationLevel) => void;
  /** When false, delegate persistence to `onChanged` to avoid double-PATCHing. */
  persist?: boolean;
  compact?: boolean;
  className?: string;
}

/**
 * Compact per-thread notification level selector reusing `ui/select.tsx` and
 * monochrome Lucide bell icons. Optimistically updates, rolls back on failure,
 * and surfaces concise inline errors.
 */
export function ThreadNotificationSelect({
  thread,
  onChanged,
  persist = true,
  compact = false,
  className,
}: ThreadNotificationSelectProps) {
  const propLevel: NotificationLevel = thread.notificationLevel ?? "inherit";
  const [level, setLevel] = useState<NotificationLevel>(propLevel);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLevel(thread.notificationLevel ?? "inherit");
    setError(null);
  }, [thread.id, thread.notificationLevel]);

  const handleChange = async (raw: string | null) => {
    if (!raw || saving) return;
    const next = raw as NotificationLevel;
    if (next === level) return;
    if (next !== "muted") {
      // Request browser permission synchronously within the click gesture (iOS/Safari requirement).
      void requestNotificationPermission();
    }
    if (!persist) {
      setLevel(next);
      onChanged?.(next);
      return;
    }
    const previous = level;
    setLevel(next);
    setSaving(true);
    setError(null);
    try {
      await mobileApi.patchThreadNotifications(thread.id, next);
      onChanged?.(next);
    } catch (err: unknown) {
      setLevel(previous);
      setError(formatMobileApiError(err, "Failed to update notifications"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn("inline-flex flex-col items-end gap-1", className)}>
      <Select value={level} onValueChange={(v) => void handleChange(v)} items={LEVEL_ITEMS}>
        <SelectTrigger
          aria-label="Thread notification level"
          disabled={saving}
          className={cn(
            compact ? "h-7 w-auto min-w-[7rem] gap-1 px-2 py-1 text-xs" : "w-36",
          )}
        >
          <LevelIcon
            level={level}
            className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]"
          />
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="min-w-[9.5rem]">
          {LEVEL_OPTIONS.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              <span className="inline-flex items-center gap-2">
                <LevelIcon
                  level={opt.value}
                  className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]"
                />
                <span>{opt.label}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <span role="alert" className="text-[11px] text-[var(--destructive-text)]">
          {error}
        </span>
      ) : null}
    </div>
  );
}
