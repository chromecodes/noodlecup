import { useEffect, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellDot,
  BellOff,
  BellRing,
  Check,
  CheckCircle2,
  CircleDollarSign,
  Clock,
  FileDown,
  FileJson,
  Mail,
  MailOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type {
  NotificationLevel,
  PatchThreadInput,
  SnoozeRule,
  SnoozeThreadInput,
  ThreadRecord,
  ThreadStats,
} from "@noodlecup/domain";
import { api } from "../api.js";
import { cn } from "../lib/cn.js";
import { formatCostUsd, formatTokens } from "../lib/format.js";
import { isSettled as isThreadSettled, isSnoozed as isThreadSnoozed, isUnread as isThreadUnread } from "../lib/sidebar.js";
import { resolveSnoozeOptions } from "../lib/threadSettings.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "./ui/dialog.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.js";

const NOTIFICATION_LEVELS: Array<{ value: NotificationLevel; label: string; icon: typeof Bell }> = [
  { value: "inherit", label: "Inherit", icon: Bell },
  { value: "all", label: "All", icon: BellRing },
  { value: "input-only", label: "Input only", icon: BellDot },
  { value: "muted", label: "Muted", icon: BellOff },
];

/**
 * Sidebar thread row popup menu: hover `⋯` trigger plus right-click on the
 * row (controlled `open` lets the row open it via `contextmenu`). All eight
 * actions from the topbar-removal blueprint §2 live here.
 */
export function ThreadMenu({
  thread,
  open,
  onOpenChange,
  onPatch,
  onRename,
  onRegenerate,
  onDelete,
  onExport,
  snoozeOptions,
  onSnooze,
  onSettle,
}: {
  thread: ThreadRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPatch: (patch: PatchThreadInput) => void;
  onRename: () => void;
  onRegenerate: () => void;
  onDelete: () => void;
  /** Thread export (blueprint §4.4.6): server render with client-side fallback. */
  onExport?: (format: "md" | "json") => void;
  snoozeOptions?: readonly SnoozeRule[];
  onSnooze?: (until: SnoozeThreadInput["until"]) => void;
  onSettle?: (settled: boolean) => void;
}) {
  const [stats, setStats] = useState<ThreadStats | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Lazy stats fetch while the menu is open (never fabricates — nulls stay null).
  useEffect(() => {
    if (!open || stats) return;
    let cancelled = false;
    api
      .threadStats(thread.id)
      .then((s) => { if (!cancelled) setStats(s); })
      .catch(() => { if (!cancelled) setStats(null); });
    return () => { cancelled = true; };
  }, [open, stats, thread.id]);

  const isPinned = thread.pinnedAt != null;
  const isArchived = thread.archivedAt != null;
  const isUnread = isThreadUnread(thread);
  const isSnoozed = isThreadSnoozed(thread);
  const isSettled = isThreadSettled(thread);
  const notificationLevel: NotificationLevel = thread.notificationLevel ?? "inherit";
  const resolvedSnooze = snoozeOptions
    ? resolveSnoozeOptions(snoozeOptions).filter((o) => o.triggerAt !== null && o.warning === null)
    : [];

  const inputTokens = stats?.inputTokens ?? null;
  const outputTokens = stats?.outputTokens ?? null;
  const totalTokens = inputTokens === null && outputTokens === null ? null : (inputTokens ?? 0) + (outputTokens ?? 0);
  const costUsd = stats?.costUsd ?? null;
  const costLine =
    totalTokens === null && costUsd === null
      ? "— (not reported)"
      : `${formatCostUsd(costUsd)} · ${formatTokens(totalTokens)} tok`;

  const handleDelete = () => {
    setConfirmDeleteOpen(true);
  };

  return (
    <>
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        data-thread-menu-trigger
        aria-label={`Actions for ${thread.title}`}
        title="Thread actions"
        className={cn(
          "inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover/thread:opacity-100",
          open && "opacity-100",
        )}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </MenuTrigger>

      <MenuContent side="bottom" align="end" className="min-w-[190px]">
        <MenuItem
          onClick={() => onPatch({ pinnedAt: isPinned ? null : Date.now() })}
        >
          {isPinned ? <PinOff className="h-3.5 w-3.5 text-[var(--muted-foreground)]" /> : <Pin className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />}
          <span>{isPinned ? "Unpin" : "Pin"}</span>
        </MenuItem>

        <MenuItem
          onClick={() => onPatch({ lastReadAt: isUnread ? Math.max(Date.now(), thread.updatedAt) : 0 })}
        >
          {isUnread ? <MailOpen className="h-3.5 w-3.5 text-[var(--muted-foreground)]" /> : <Mail className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />}
          <span>{isUnread ? "Mark as read" : "Mark as unread"}</span>
        </MenuItem>

        <MenuSeparator />

        {onSnooze ? (
          <>
            <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
              Snooze
            </div>
            {resolvedSnooze.map((opt) => (
              <MenuItem key={opt.rule.id} onClick={() => onSnooze(opt.triggerAt!)}>
                <Clock className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                <span className="flex-1">{opt.label}</span>
                <span className="text-[10px] text-[var(--subtle-foreground)]">{opt.timeHint}</span>
              </MenuItem>
            ))}
            <MenuItem onClick={() => onSnooze("indefinitely")}>
              <Clock className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <span>Indefinitely</span>
            </MenuItem>
            {isSnoozed ? (
              <MenuItem onClick={() => onSnooze(null)}>
                <RotateCcw className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                <span>Unsnooze</span>
              </MenuItem>
            ) : null}
            <MenuSeparator />
          </>
        ) : null}

        {onSettle ? (
          <MenuItem onClick={() => onSettle(!isSettled)}>
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>{isSettled ? "Unsettle" : "Settle"}</span>
          </MenuItem>
        ) : null}

        <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
          Notification
        </div>
        {NOTIFICATION_LEVELS.map(({ value, label, icon: Icon }) => (
          <MenuItem
            key={value}
            onClick={() => onPatch({ notificationLevel: value })}
            className={cn(notificationLevel === value && "text-[var(--foreground)]")}
          >
            <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span className="flex-1">{label}</span>
            {notificationLevel === value ? <Check className="h-3.5 w-3.5 text-[var(--primary)]" /> : null}
          </MenuItem>
        ))}

        <MenuSeparator />

        {/* Read-only cost info — honest dash when the harness reports nothing. */}
        <div className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-[var(--muted-foreground)]">
          <CircleDollarSign className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title="Reported token usage & cost for this thread">
            Cost: {costLine}
          </span>
        </div>

        {onExport ? (
          <>
            <MenuItem onClick={() => onExport("md")}>
              <FileDown className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <span>Export as Markdown</span>
            </MenuItem>
            <MenuItem onClick={() => onExport("json")}>
              <FileJson className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <span>Export as JSON</span>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}

        <MenuItem onClick={onRename}>
          <Pencil className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
          <span>Rename</span>
        </MenuItem>
        <MenuItem onClick={onRegenerate}>
          <RotateCcw className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
          <span>Regenerate name</span>
        </MenuItem>

        <MenuSeparator />

        <MenuItem
          onClick={() => onPatch({ archivedAt: isArchived ? null : Date.now() })}
        >
          {isArchived ? <ArchiveRestore className="h-3.5 w-3.5 text-[var(--muted-foreground)]" /> : <Archive className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />}
          <span>{isArchived ? "Unarchive" : "Archive"}</span>
        </MenuItem>
        <MenuItem
          onClick={handleDelete}
          className="text-[var(--destructive-text)] focus:text-[var(--destructive-text)] data-[highlighted]:bg-[var(--surface-destructive)]"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Delete</span>
        </MenuItem>
      </MenuContent>
    </Menu>

    <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
      <DialogContent title="Delete thread" className="max-w-md" onClose={() => setConfirmDeleteOpen(false)}>
        <DialogDescription>
          Delete &ldquo;{thread.title}&rdquo;? This permanently removes its message history.
        </DialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDeleteOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              setConfirmDeleteOpen(false);
              onDelete();
            }}
          >
            Delete
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}