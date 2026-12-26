import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code,
  FileSearch,
  Folder,
  FolderOpen,
  Loader2,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Send,
  WrapText,
  X,
  Zap,
} from "lucide-react";
import type { OpenInAppInput } from "@noodlecup/domain";
import { api, ApiError, isMissingEndpoint } from "../../api.js";
import type { ProjectFileContent } from "../../lib/phaseT9Types.js";
import type { ProjectFileEntry } from "../../lib/projectFiles.js";
import {
  ancestorFolders,
  buildFileTree,
  collectAllDirPaths,
  filterFileTree,
  flattenVisibleTree,
} from "../../lib/fileTree.js";
import { readFilesWordWrapPref, writeFilesWordWrapPref } from "../../lib/prefs.js";
import { highlightCodeToLines } from "../../lib/syntaxHighlight.js";
import { cn } from "../../lib/cn.js";
import { copyToClipboard } from "../../lib/clipboard.js";
import { FileTypeIcon } from "../FileReferenceLink.js";
import { Alert } from "../ui/alert.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu.js";

const MAX_RENDERED_LINES = 20_000;
const SNIPPET_MAX_LINES = 2_000;

const OPEN_IN_APPS: Array<{ app: OpenInAppInput["app"]; label: string; icon: typeof Code }> = [
  { app: "vscode", label: "VS Code", icon: Code },
  { app: "cursor", label: "Cursor", icon: MousePointerClick },
  { app: "zed", label: "Zed", icon: Zap },
  { app: "files", label: "File Manager", icon: FolderOpen },
];

export interface FileOpenRequest {
  path: string;
  token: number;
}

/**
 * Collapsible Project File Manager + Read-only Quick Code Viewer.
 *
 * Displays a sorted folder-first tree of project files via
 * `GET /api/projects/:id/files`. Clicking any file (or receiving an
 * `openFileRequest` from a chat link) expands its ancestor folders and loads
 * it read-only with line numbers, copy, snippet, Open in IDE, and calm 403
 * secret-file banner.
 */
export function FilesTab({
  projectId,
  openFileRequest,
  onInsertComposerText,
  onError,
}: {
  projectId: string | null;
  openFileRequest?: FileOpenRequest | null;
  onInsertComposerText?: (text: string) => void;
  onError?: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<ProjectFileEntry[] | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<ProjectFileContent | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [wordWrap, setWordWrap] = useState<boolean>(() => readFilesWordWrapPref());
  /** 403 from the secret-file denylist — calm banner, not an error. */
  const [secretBlocked, setSecretBlocked] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const loadTree = useCallback(() => {
    if (!projectId) {
      setEntries(null);
      return;
    }
    setLoadingTree(true);
    void api
      .projectFiles(projectId, "", 500)
      .then((res) => {
        const list = res.ok && res.data ? res.data : [];
        setEntries(list);
      })
      .catch(() => setEntries([]))
      .finally(() => setLoadingTree(false));
  }, [projectId]);

  useEffect(() => {
    loadTree();
  }, [loadTree]);

  const tree = useMemo(() => buildFileTree(entries ?? []), [entries]);
  const filteredTree = useMemo(() => filterFileTree(tree, query), [tree, query]);
  const isSearching = query.trim().length > 0;
  const visibleExpanded = useMemo(
    () => (isSearching ? new Set(collectAllDirPaths(filteredTree)) : expanded),
    [isSearching, filteredTree, expanded],
  );
  const rows = useMemo(
    () => flattenVisibleTree(filteredTree, visibleExpanded),
    [filteredTree, visibleExpanded],
  );

  const toggleDir = useCallback((dirPath: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const openFile = useCallback(
    async (path: string) => {
      if (!projectId) return;
      const clean = path.replace(/\\/g, "/").replace(/^\/+/, "");
      setSelectedPath(clean);
      setExpanded((cur) => {
        const ancestors = ancestorFolders(clean);
        if (ancestors.length === 0) return cur;
        const next = new Set(cur);
        for (const a of ancestors) next.add(a);
        return next;
      });
      setFileLoading(true);
      setSecretBlocked(null);
      setFileError(null);
      setFile(null);
      try {
        const res = await api.projectFile(projectId, clean);
        if (res.ok && res.data) {
          setFile(res.data);
        } else {
          setFileError("This file could not be read.");
        }
      } catch (e: unknown) {
        if (e instanceof ApiError && e.status === 403) {
          setSecretBlocked(clean);
        } else if (isMissingEndpoint(e)) {
          setFileError("Not available on this server yet — the file read seam ships with a newer Noodlecup server.");
        } else {
          setFileError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        setFileLoading(false);
      }
    },
    [projectId],
  );

  // React to external file-open requests (e.g. clicking a file link in chat).
  useEffect(() => {
    if (!openFileRequest || !projectId) return;
    void openFile(openFileRequest.path);
  }, [openFileRequest?.token, openFileRequest?.path, projectId, openFile]);

  const handleOpenInApp = async (app: OpenInAppInput["app"]) => {
    if (!projectId || !selectedPath) return;
    try {
      await api.openProjectInPath(projectId, { app, path: selectedPath });
    } catch (e: unknown) {
      if (isMissingEndpoint(e)) {
        try {
          await api.openProjectInApp(projectId, app);
        } catch (e2) {
          onError?.(e2 instanceof Error ? e2.message : String(e2));
        }
      } else {
        onError?.(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const lines = useMemo(() => (file ? file.content.split("\n") : []), [file]);
  const highlighted = useMemo(
    () => (file ? highlightCodeToLines(file.content, file.path) : null),
    [file],
  );
  const renderedLines = lines.length > MAX_RENDERED_LINES ? lines.slice(0, MAX_RENDERED_LINES) : lines;
  const toggleWordWrap = () => {
    setWordWrap((cur) => {
      const next = !cur;
      writeFilesWordWrapPref(next);
      return next;
    });
  };

  const sendSnippet = () => {
    if (!file || !onInsertComposerText) return;
    const body = lines.slice(0, SNIPPET_MAX_LINES).join("\n");
    const truncatedNote =
      lines.length > SNIPPET_MAX_LINES
        ? `\n\n_(snippet truncated to the first ${SNIPPET_MAX_LINES.toLocaleString()} of ${lines.length.toLocaleString()} lines)_`
        : "";
    onInsertComposerText(`From \`${file.path}\`:\n\n\`\`\`${extOf(file.path)}\n${body}\n\`\`${truncatedNote}`);
  };

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        Open a thread with a project to browse its files.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar: toggle tree + filter input + refresh */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setTreeCollapsed((v) => !v)}
          title={treeCollapsed ? "Show file tree" : "Hide file tree"}
          aria-label={treeCollapsed ? "Show file tree" : "Hide file tree"}
          className="h-6 w-6 shrink-0"
        >
          {treeCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
        </Button>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter files…"
            aria-label="Filter project files"
            className="h-6 w-full pl-6 pr-5 text-[11px]"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear file filter"
              className="absolute right-1 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] hover:text-[var(--foreground)]"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          ) : null}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={loadTree}
          title="Refresh files"
          aria-label="Refresh files"
          className="h-6 w-6 shrink-0"
        >
          {loadingTree ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Collapsible folder/file tree */}
        {treeCollapsed ? null : (
          <div
            role="tree"
            aria-label="Project files"
            className="w-48 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] py-1"
          >
            {entries === null ? (
              <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">Loading tree…</div>
            ) : rows.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">
                {isSearching ? "No matching files." : "No files found."}
              </div>
            ) : (
              rows.map(({ node, depth, expanded: isExpanded }) => {
                const paddingLeft = 6 + depth * 12;
                if (node.type === "dir") {
                  return (
                    <button
                      key={`dir:${node.path}`}
                      type="button"
                      role="treeitem"
                      aria-expanded={isExpanded}
                      onClick={() => toggleDir(node.path)}
                      style={{ paddingLeft }}
                      className="flex w-full cursor-pointer items-center gap-1 pr-2 py-1 text-left text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                      title={node.path}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                      )}
                      {isExpanded ? (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
                      ) : (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{node.name}</span>
                    </button>
                  );
                }
                return (
                  <button
                    key={`file:${node.path}`}
                    type="button"
                    role="treeitem"
                    aria-selected={selectedPath === node.path}
                    onClick={() => void openFile(node.path)}
                    style={{ paddingLeft: paddingLeft + 14 }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-1.5 pr-2 py-1 text-left font-mono text-[11px] transition",
                      selectedPath === node.path
                        ? "bg-[var(--state-active)] text-[var(--foreground)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                    title={node.path}
                  >
                    <FileTypeIcon path={node.path} className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
                    <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  </button>
                );
              })
            )}
          </div>
        )}

        {/* Viewer */}
        <div className="min-w-0 flex-1 overflow-hidden">
          {secretBlocked ? (
            <div className="p-3">
              <Alert variant="warning" className="text-xs">
                <FileSearch className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <span className="font-mono">{secretBlocked}</span> is a protected secret file — Noodlecup
                  never reads <span className="font-mono">.env</span>, key, certificate, or credential files.
                </span>
              </Alert>
            </div>
          ) : fileLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>Loading…</span>
            </div>
          ) : fileError ? (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--subtle-foreground)]">
              {fileError}
            </div>
          ) : file === null ? (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
              Select a file to view it read-only.
            </div>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              {/* Viewer header */}
              <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1">
                <FileTypeIcon path={file.path} className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]" />
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]" title={file.path}>
                  {file.path}
                </span>
                {file.truncated ? (
                  <span className="shrink-0 rounded border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-1 py-px text-[9px] text-[var(--warning-text)]">
                    capped
                  </span>
                ) : null}
                <Button
                  variant={wordWrap ? "secondary" : "ghost"}
                  size="xs"
                  aria-pressed={wordWrap}
                  onClick={toggleWordWrap}
                  title={wordWrap ? "Disable word wrap" : "Enable word wrap"}
                >
                  <WrapText className="h-3 w-3" aria-hidden="true" />
                  <span>Wrap</span>
                </Button>
                <Button variant="ghost" size="xs" onClick={() => void copyToClipboard(file.content)} title="Copy file contents">
                  Copy
                </Button>
                {onInsertComposerText ? (
                  <Button variant="ghost" size="xs" onClick={sendSnippet} title="Send this file as a chat snippet">
                    <Send className="h-3 w-3" aria-hidden="true" />
                    <span>Snippet</span>
                  </Button>
                ) : null}
                <Menu>
                  <MenuTrigger
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    title="Open in external app"
                  >
                    <Code className="h-3 w-3" aria-hidden="true" />
                    <span>Open in…</span>
                  </MenuTrigger>
                  <MenuContent side="bottom" align="end" className="min-w-[160px]">
                    {OPEN_IN_APPS.map(({ app, label, icon: Icon }) => (
                      <MenuItem key={app} onClick={() => void handleOpenInApp(app)}>
                        <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                        <span>{label}</span>
                      </MenuItem>
                    ))}
                  </MenuContent>
                </Menu>
              </div>

              {/* Line-numbered read-only viewer */}
              <div className="min-h-0 flex-1 overflow-auto bg-[var(--surface-recessed)]">
                <pre
                  className={cn(
                    "hljs font-mono text-[11.5px] leading-[1.5] text-[var(--foreground)]",
                    wordWrap ? "w-full" : "w-max min-w-full",
                  )}
                >
                  {renderedLines.map((line, i) => {
                    const hlLine = highlighted?.lines[i];
                    return (
                      <div key={i} className="flex px-2 hover:bg-[var(--state-hover)]">
                        <span className="w-12 shrink-0 select-none pr-3 text-right text-[var(--subtle-foreground)]">
                          {i + 1}
                        </span>
                        {hlLine !== undefined ? (
                          <span
                            className={cn("min-w-0 flex-1", wordWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre")}
                            dangerouslySetInnerHTML={{ __html: hlLine.length > 0 ? hlLine : " " }}
                          />
                        ) : (
                          <span className={cn("min-w-0 flex-1", wordWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre")}>
                            {line.length > 0 ? line : " "}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </pre>
                {lines.length > MAX_RENDERED_LINES ? (
                  <div className="border-t border-[var(--border-hairline)] px-2 py-1 text-[10px] text-[var(--subtle-foreground)]">
                    Showing the first {MAX_RENDERED_LINES.toLocaleString()} of {lines.length.toLocaleString()} lines.
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** File extension for the snippet fence language (honest fallback: empty). */
function extOf(path: string): string {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}
