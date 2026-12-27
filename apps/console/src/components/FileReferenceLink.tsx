import { Fragment, useMemo } from "react";
import {
  Code,
  File,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  MousePointerClick,
  Palette,
  Terminal,
  Zap,
} from "lucide-react";
import type { OpenInAppInput } from "@noodlecup/domain";
import { copyToClipboard } from "../lib/clipboard.js";
import { cn } from "../lib/cn.js";
import { classifyFileIcon, type FileIconKind } from "../lib/fileIcons.js";
import { fileBasename, splitTextByFileReferences, type FileReference } from "../lib/fileLinks.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.js";

/** Apps offered when opening a file reference (same set as the topbar). */
const OPEN_IN_APPS: Array<{ app: OpenInAppInput["app"]; label: string; icon: typeof Code }> = [
  { app: "vscode", label: "VS Code", icon: Code },
  { app: "cursor", label: "Cursor", icon: MousePointerClick },
  { app: "zed", label: "Zed", icon: Zap },
  { app: "files", label: "File Manager", icon: FolderOpen },
];

const ICON_MAP: Record<FileIconKind, typeof File> = {
  markdown: FileText,
  code: FileCode2,
  config: FileJson,
  data: FileSpreadsheet,
  style: Palette,
  shell: Terminal,
  image: FileImage,
  text: FileText,
  file: File,
};

/** Monochrome T3-style file-type icon chosen by file extension. */
export function FileTypeIcon({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  const Icon = ICON_MAP[classifyFileIcon(path)];
  return <Icon className={cn("h-3.5 w-3.5 shrink-0 opacity-90", className)} aria-hidden="true" />;
}

/**
 * Optional origin context for a clicked file reference (e.g. a Parallel Chat
 * tab whose thread belongs to a different project than the main workspace).
 */
export interface FileLinkContext {
  threadId?: string | null;
  projectId?: string | null;
}

/** Handler signature: which app + which validated reference to open. */
export type OpenInAppHandler = (
  app: OpenInAppInput["app"],
  reference: FileReference,
  context?: FileLinkContext,
) => void;

/** Handler signature: open a file reference directly inside the right-panel Files tab. */
export type OpenFileInPanelHandler = (
  reference: FileReference,
  context?: FileLinkContext,
) => void;

/**
 * One clickable file reference (T3-style inline pill with file-type icon).
 *
 * - When `onOpenFile` is provided and the reference is inside the project root
 *   (or relative), primary click opens it read-only in the right-panel Files tab.
 * - When the reference points outside the project root (or no panel handler is
 *   given), clicking opens the IDE launcher menu ("Open in VS Code / Cursor /
 *   Zed / File Manager / Copy").
 */
export function FileReferenceLink({
  reference,
  onOpenInApp,
  onOpenFile,
  displayLabel,
  context,
  className,
}: {
  reference: FileReference;
  onOpenInApp?: OpenInAppHandler;
  onOpenFile?: OpenFileInPanelHandler;
  /** Optional readable label (e.g. basename for `file://` markdown links). */
  displayLabel?: string;
  /** Optional origin thread/project for cross-project panel tabs. */
  context?: FileLinkContext;
  className?: string;
}) {
  const label = displayLabel?.trim() || (reference.insideProject === false ? fileBasename(reference.path) : reference.raw);
  const fullTooltip = reference.absolutePath ?? reference.raw;
  const canOpenInPanel = Boolean(onOpenFile) && reference.insideProject !== false && !reference.isDirectory;

  const pillClasses = cn(
    "inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-px align-baseline font-mono text-[1em] leading-snug text-[var(--file-accent)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
    className,
  );
  const iconFor = (path: string) =>
    reference.isDirectory ? (
      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
    ) : (
      <FileTypeIcon path={path} className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
    );

  if (canOpenInPanel && onOpenFile) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenFile(reference, context);
        }}
        title={`Open ${fullTooltip} in Files panel`}
        className={pillClasses}
      >
        {iconFor(reference.path)}
        <span className="min-w-0 truncate">{label}</span>
      </button>
    );
  }

  if (!onOpenInApp) {
    return (
      <span
        className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-px align-baseline font-mono text-[1em] leading-snug text-[var(--file-accent)]"
        title={fullTooltip}
      >
        {iconFor(reference.path)}
        <span className="min-w-0 truncate">{label}</span>
      </span>
    );
  }

  return (
    <Menu>
      <MenuTrigger className={pillClasses} title={`Open ${fullTooltip} in…`}>
        {iconFor(reference.path)}
        <span className="min-w-0 truncate">{label}</span>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="min-w-[170px]">
        {OPEN_IN_APPS.map(({ app, label: appLabel, icon: Icon }) => (
          <MenuItem key={app} onClick={() => onOpenInApp(app, reference, context)}>
            <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
            <span>{appLabel}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => void copyToClipboard(fullTooltip)}>
          <Code className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
          <span>Copy path</span>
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
  onOpenFile,
  context,
  className,
}: {
  text: string;
  onOpenInApp?: OpenInAppHandler;
  onOpenFile?: OpenFileInPanelHandler;
  context?: FileLinkContext;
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
          <FileReferenceLink
            key={i}
            reference={seg.ref}
            {...(onOpenInApp ? { onOpenInApp } : {})}
            {...(onOpenFile ? { onOpenFile } : {})}
            {...(context ? { context } : {})}
          />
        ),
      )}
    </span>
  );
}
