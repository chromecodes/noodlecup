import { useEffect, useState } from "react";
import { AppWindow, Code, FolderOpen, MousePointerClick, PanelRight, Zap } from "lucide-react";
import type { OpenInAppInput, PatchThreadInput, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.js";
import { ThreadMenu } from "./ThreadMenu.js";

const OPEN_IN_APPS: Array<{ app: OpenInAppInput["app"]; label: string; icon: typeof Code }> = [
  { app: "vscode", label: "VS Code", icon: Code },
  { app: "cursor", label: "Cursor", icon: MousePointerClick },
  { app: "zed", label: "Zed", icon: Zap },
  { app: "files", label: "File Manager", icon: FolderOpen },
];

/**
 * Minimal IDE-grade workspace top bar (blueprint §4.1): the active thread
 * title (double-click to rename inline) with the exact existing `<ThreadMenu>`
 * behind the `⋯` trigger, plus the safe server-backed "Open in App" launcher
 * and the docked right panel toggle. Reuses every shared piece — no new
 * menu, button, or icon language.
 */
export function WorkspaceTopBar({
  thread,
  project,
  rightPanelOpen,
  onToggleRightPanel,
  onPatch,
  onRegenerate,
  onDelete,
  onRenameCommit,
  onOpenInApp,
}: {
  thread: ThreadRecord;
  project: ProjectRecord | null;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
  onPatch: (patch: PatchThreadInput) => void;
  onRegenerate: () => void;
  onDelete: () => void;
  /** Commit an inline rename (Enter/blur); empty titles are ignored by the bar. */
  onRenameCommit: (title: string) => void;
  onOpenInApp: (app: OpenInAppInput["app"]) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(thread.title);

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
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--background)] pl-3 pr-2">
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
          />
        </span>
      </div>

      {/* Right: Open in App + right panel toggle */}
      <div className="flex shrink-0 items-center gap-1">
        <Menu>
          <MenuTrigger
            disabled={!project}
            aria-label="Open in app"
            title={project ? `Open this project in an external app (${project.name})` : "No project attached to this thread"}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
              !project && "pointer-events-none opacity-40",
            )}
          >
            <AppWindow className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Open in App</span>
          </MenuTrigger>
          <MenuContent side="bottom" align="end" className="min-w-[160px]">
            {OPEN_IN_APPS.map(({ app, label, icon: Icon }) => (
              <MenuItem key={app} onClick={() => onOpenInApp(app)}>
                <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                <span>{label}</span>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleRightPanel}
          aria-pressed={rightPanelOpen}
          aria-label="Toggle right panel"
          title="Toggle right panel (Ctrl+J)"
          className={cn(rightPanelOpen && "bg-[var(--state-active)] text-[var(--foreground)]")}
        >
          <PanelRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
