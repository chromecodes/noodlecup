import { useEffect, useState } from "react";
import { AppWindow, ChevronDown, Code, FolderOpen, MousePointerClick, ShieldAlert, SlidersHorizontal, Zap } from "lucide-react";
import type { OpenInAppInput, PatchThreadInput, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { api, type GitConflictRecord } from "../api.js";
import { cn } from "../lib/cn.js";
import { formatForkSourceLabel } from "../lib/sessionImport.js";
import { countActiveOverrides } from "../lib/threadMcpPolicy.js";
import { AgentMonitorStrip } from "./AgentMonitorStrip.js";
import { CopyButton } from "./CopyButton.js";
import { Badge } from "./ui/badge.js";
import { Input } from "./ui/input.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { ThreadMenu } from "./ThreadMenu.js";
import { ThreadMcpOverridesPanel } from "./panel/ThreadMcpOverridesPopover.js";
import { ThreadNotificationSelect } from "./mobile/ThreadNotificationSelect.js";

const OPEN_IN_APPS: Array<{ app: OpenInAppInput["app"]; label: string; icon: typeof Code }> = [
  { app: "vscode", label: "VS Code", icon: Code },
  { app: "cursor", label: "Cursor", icon: MousePointerClick },
  { app: "zed", label: "Zed", icon: Zap },
  { app: "files", label: "File Manager", icon: FolderOpen },
];

/**
 * Minimal IDE-grade workspace top bar (blueprint §4.1): the active thread
 * title (double-click to rename inline) with the exact existing `<ThreadMenu>`
 * behind the `⋯` trigger, plus the safe server-backed "Open in App" launcher.
 * The `PanelRight` Sub Actions toggle lives in the shell headers (right end
 * of the Sub Actions Top Bar, falling back here) — this bar keeps the fixed
 * `h-10` height shared by every column top bar. Reuses every shared piece —
 * no new menu, button, or icon language.
 */
export function WorkspaceTopBar({
  thread,
  project,
  onPatch,
  onRegenerate,
  onDelete,
  onRenameCommit,
  onOpenInApp,
  onExport,
  threads = [],
  onOpenThread,
}: {
  thread: ThreadRecord;
  project: ProjectRecord | null;
  onPatch: (patch: PatchThreadInput) => void;
  onRegenerate: () => void;
  onDelete: () => void;
  /** Commit an inline rename (Enter/blur); empty titles are ignored by the bar. */
  onRenameCommit: (title: string) => void;
  onOpenInApp: (app: OpenInAppInput["app"]) => void;
  /** Thread export (Markdown/JSON) via the `⋯` menu. */
  onExport?: (format: "md" | "json") => void;
  /** Phase T9 D4: all threads for the agent monitoring strip. */
  threads?: readonly ThreadRecord[];
  /** Phase T9 D4: quick-jump from the monitoring strip. */
  onOpenThread?: (threadId: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(thread.title);

  // Phase T9.5: per-thread MCP override count badge (0 → renders nothing).
  const [mcpOverrideCount, setMcpOverrideCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void api
      .listThreadMcpOverrides(thread.id)
      .then((res) => {
        if (cancelled) return;
        setMcpOverrideCount(res.ok && res.data ? countActiveOverrides(res.data) : 0);
      })
      .catch(() => {
        if (!cancelled) setMcpOverrideCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [thread.id]);

  // M0 Conflict Radar (blueprint §4.4.5): read-only badge + popover. Renders
  // nothing when the endpoint is absent (404/501) or no conflicts exist.
  const [conflicts, setConflicts] = useState<GitConflictRecord[] | null>(null);
  useEffect(() => {
    if (!project) {
      setConflicts(null);
      return;
    }
    let cancelled = false;
    void api
      .gitConflicts(project.id)
      .then((res) => {
        if (cancelled) return;
        setConflicts(res.ok && res.data && res.data.length > 0 ? res.data : null);
      })
      .catch(() => {
        if (!cancelled) setConflicts(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  // A thread switch while renaming must not carry the old draft over.
  useEffect(() => {
    setRenaming(false);
    setRenameDraft(thread.title);
  }, [thread.id, thread.title]);

  const startRename = () => {
    setRenameDraft(thread.title);
    setRenaming(true);
  };

  const commitRename = () => {
    const next = renameDraft.trim();
    setRenaming(false);
    if (next.length > 0 && next !== thread.title) onRenameCommit(next);
  };

  return (
    <div className="flex h-10 min-w-0 flex-1 items-center gap-1.5 bg-[var(--background)] pl-2 pr-1.5 md:gap-2 md:pl-3 md:pr-2">
      {/* Left: thread title + the existing ThreadMenu */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {renaming ? (
          <Input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commitRename(); }
              if (e.key === "Escape") { e.preventDefault(); setRenaming(false); }
            }}
            aria-label="Rename thread"
            className="h-7 max-w-[320px] px-2 text-sm font-semibold"
          />
        ) : (
          <h1
            className="min-w-0 cursor-default truncate text-sm font-semibold tracking-tight text-[var(--foreground)]"
            onDoubleClick={startRename}
            title={`${thread.title} — double-click to rename`}
          >
            {thread.title}
          </h1>
        )}
        {formatForkSourceLabel(thread.forkSourceJson) ? (
          <Badge variant="outline" className="hidden shrink-0 text-[10px] sm:inline-flex">
            {formatForkSourceLabel(thread.forkSourceJson)}
          </Badge>
        ) : null}
        {/* Unobtrusive threadId chip with one-click copy for testing/debugging. */}
        <span
          className="hidden max-w-[140px] shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] pl-1.5 pr-0.5 py-0.5 font-mono text-[10px] text-[var(--subtle-foreground)] lg:inline-flex"
          title={`Thread ID: ${thread.id}`}
        >
          <span className="truncate select-all">{thread.id}</span>
          <CopyButton
            text={thread.id}
            label="Copy thread ID"
            className="h-4 w-4 justify-center border-0 p-0 hover:bg-[var(--state-hover)]"
          />
        </span>
        {/* `group/thread` lets the shared ThreadMenu trigger reveal on hover. */}
        <span className="group/thread flex shrink-0 items-center">
          <ThreadMenu
            thread={thread}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            onPatch={onPatch}
            onRename={startRename}
            onRegenerate={onRegenerate}
            onDelete={onDelete}
            {...(onExport ? { onExport } : {})}
          />
        </span>
      </div>

      {/* Right: Agent monitor · MCP overrides · Conflict Radar · IDE split-button */}
      <div className="flex shrink-0 items-center gap-1">
        {threads.length > 0 ? (
          <div className="hidden md:flex">
            <AgentMonitorStrip threads={threads} {...(onOpenThread ? { onOpenThread } : {})} />
          </div>
        ) : null}
        {mcpOverrideCount > 0 ? (
          <Popover>
            <PopoverTrigger
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-[var(--primary)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              title={`${mcpOverrideCount} per-thread MCP override${mcpOverrideCount === 1 ? "" : "s"}`}
              aria-label={`Open per-thread MCP overrides (${mcpOverrideCount} active)`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums">{mcpOverrideCount}</span>
            </PopoverTrigger>
            <PopoverContent side="bottom" align="end" className="p-0">
              <ThreadMcpOverridesPanel
                threadId={thread.id}
                projectId={project?.id ?? null}
                onOverrideCountChange={setMcpOverrideCount}
              />
            </PopoverContent>
          </Popover>
        ) : null}
        {conflicts ? (
          <Popover>
            <PopoverTrigger
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-[var(--warning-text)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              title={`Conflicts with ${conflicts.length} branch${conflicts.length === 1 ? "" : "es"}`}
              aria-label={`Conflicts with ${conflicts.length} branches`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span className="tabular-nums">{conflicts.length}</span>
            </PopoverTrigger>
            <PopoverContent side="bottom" align="end" className="w-72 p-2">
              <div className="px-1.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                Conflicts with {conflicts.length} branch{conflicts.length === 1 ? "" : "es"}
              </div>
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {conflicts.map((c) => (
                  <li key={c.path} className="rounded-lg px-1.5 py-1 text-xs">
                    <div className="truncate font-mono text-[11px] text-[var(--foreground)]" title={c.path}>
                      {c.path}
                    </div>
                    {c.branches.length > 0 ? (
                      <div className="mt-0.5 truncate text-[10px] text-[var(--muted-foreground)]">
                        {c.branches.join(", ")}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : null}
        <ThreadNotificationSelect
          thread={thread}
          persist={false}
          compact
          onChanged={(notificationLevel) => onPatch({ notificationLevel })}
        />
        {/* Phase T9 D1: IDE split-button — quick-open (VS Code) + app picker */}
        <div
          className={cn(
            "hidden shrink-0 items-center overflow-hidden rounded-md border border-[var(--border-hairline)] sm:flex",
            !project && "pointer-events-none opacity-40",
          )}
        >
          <button
            type="button"
            disabled={!project}
            onClick={() => onOpenInApp("vscode")}
            title={
              project
                ? `Open this thread's worktree in VS Code (${project.name})`
                : "No project attached to this thread"
            }
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            <AppWindow className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Open in App</span>
          </button>
          <Menu>
            <MenuTrigger
              disabled={!project}
              aria-label="Choose IDE or file manager"
              title="Choose which app to open with"
              className="inline-flex h-7 w-6 cursor-pointer items-center justify-center border-l border-[var(--border-hairline)] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            </MenuTrigger>
            <MenuContent side="bottom" align="end" className="min-w-[160px]">
              {OPEN_IN_APPS.map(({ app, label, icon: Icon }) => (
                <MenuItem key={app} onClick={() => onOpenInApp(app)}>
                  <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                  <span>{label}</span>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        </div>
      </div>
    </div>
  );
}
