import { Fragment, useMemo } from "react";
import { Code, FolderOpen, MousePointerClick, Zap } from "lucide-react";
import type { OpenInAppInput } from "@noodlecup/domain";
import { copyToClipboard } from "../lib/clipboard.js";
import { cn } from "../lib/cn.js";
import { splitTextByFileReferences, type FileReference } from "../lib/fileLinks.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.js";

/** Apps offered when opening a file reference (same set as the topbar). */
const OPEN_IN_APPS: Array<{ app: OpenInAppInput["app"]; label: string; icon: typeof Code }> = [
  { app: "vscode", label: "VS Code", icon: Code },
  { app: "cursor", label: "Cursor", icon: MousePointerClick },
  { app: "zed", label: "Zed", icon: Zap },
  { app: "files", label: "File Manager", icon: FolderOpen },
];

/** Handler signature: which app + which validated reference to open. */
export type OpenInAppHandler = (app: OpenInAppInput["app"], reference: FileReference) => void;

/**
 * One clickable `file:line` reference (Phase T9 D1). Clicking opens a small
 * menu (VS Code / Cursor / Zed / File Manager / copy path); the server
 * re-validates traversal-safety before launching. Without a handler the
 * reference degrades to a calm non-clickable code span — never a dead link.
 */
export function FileReferenceLink({
  reference,
  onOpenInApp,
  className,
}: {
  reference: FileReference;
  onOpenInApp?: OpenInAppHandler;
  className?: string;
}) {
  if (!onOpenInApp) {
    return (
      <code className={cn("font-mono text-[0.9em] text-[var(--file-accent)]", className)}>
        {reference.raw}
      </code>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        className={cn(
          "inline cursor-pointer font-mono text-[0.9em] text-[var(--file-accent)] underline decoration-dotted underline-offset-2 transition hover:opacity-80 outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          className,
        )}
        title={`Open ${reference.raw} in…`}
      >
        {reference.raw}
      </MenuTrigger>
      <MenuContent side="top" align="start" className="min-w-[170px]">
        {OPEN_IN_APPS.map(({ app, label, icon: Icon }) => (
          <MenuItem key={app} onClick={() => onOpenInApp(app, reference)}>
            <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
            <span>{label}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => void copyToClipboard(reference.raw)}>
          <Code className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
          <span>Copy reference</span>
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/**
 * Renders plain text (diff lines, error messages, tool output) with every
 * safe `file:line` reference as a clickable {@link FileReferenceLink}.
 */
export function FileReferenceText({
  text,
  onOpenInApp,
  className,
}: {
  text: string;
  onOpenInApp?: OpenInAppHandler;
  className?: string;
}) {
  const segments = useMemo(() => splitTextByFileReferences(text), [text]);
  if (segments.length === 0) return <span className={className}>{text}</span>;
  return (
    <span className={className}>
      {segments.map((seg, i) =>
        seg.type === "text" ? (
          <Fragment key={i}>{seg.text}</Fragment>
        ) : (
          <FileReferenceLink key={i} reference={seg.ref} {...(onOpenInApp ? { onOpenInApp } : {})} />
        ),
      )}
    </span>
  );
}