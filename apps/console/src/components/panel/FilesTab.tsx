import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Code, FileSearch, FolderOpen, Loader2, MousePointerClick, Search, Send, Zap } from "lucide-react";
import type { OpenInAppInput } from "@noodlecup/domain";
import { api, ApiError, isMissingEndpoint } from "../../api.js";
import type { ProjectFileContent } from "../../lib/phaseT9Types.js";
import { cn } from "../../lib/cn.js";
import { copyToClipboard } from "../../lib/clipboard.js";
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

/**
 * Phase T9 D2 — Quick Code Viewer tab.
 *
 * Project file search + read-only, line-numbered viewing through the bounded
 * `/api/projects/:id/file` seam. Secret files (`.env*`, keys, certificates)
 * answer 403 and render a calm banner — never an error toast. "Open in IDE"
 * and "Send snippet to chat" reuse the shell's existing seams.
 */
export function FilesTab({
  projectId,
  onInsertComposerText,
  onError,
}: {
  projectId: string | null;
  onInsertComposerText?: (text: string) => void;
  onError?: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ path: string; name: string; isDirectory?: boolean }[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<ProjectFileContent | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  /** 403 from the secret-file denylist — calm banner, not an error. */
  const [secretBlocked, setSecretBlocked] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); }, []);

  // Debounced file search.
  useEffect(() => {
    if (!projectId) {
      setResults(null);
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      setSearching(true);
      void api
        .projectFiles(projectId, query, 100)
        .then((res) => setResults(res.ok && res.data ? res.data : []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 200);
    return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); };
  }, [projectId, query]);

  const openFile = useCallback(
    async (path: string) => {
      if (!projectId) return;
      setSelectedPath(path);
      setFileLoading(true);
      setSecretBlocked(null);
      setFileError(null);
      setFile(null);
      try {
        const res = await api.projectFile(projectId, path);
        if (res.ok && res.data) {
          setFile(res.data);
        } else {
          setFileError("This file could not be read.");
        }
      } catch (e: unknown) {
        if (e instanceof ApiError && e.status === 403) {
          setSecretBlocked(path);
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
  const renderedLines = lines.length > MAX_RENDERED_LINES ? lines.slice(0, MAX_RENDERED_LINES) : lines;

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
      {/* Search bar */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search project files…"
          aria-label="Search project files"
          className="h-6 flex-1 px-2 text-[11px]"
        />
        {searching ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--subtle-foreground)]" aria-hidden="true" /> : null}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* File list */}
        <div className="w-44 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] py-1">
          {results === null ? (
            <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">Searching…</div>
          ) : results.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">No files match.</div>
          ) : (
            results.map((entry) => (
              <button
                key={entry.path}
                type="button"
                disabled={entry.isDirectory}
                onClick={() => void openFile(entry.path)}
                className={cn(
                  "block w-full cursor-pointer truncate px-2 py-1 text-left font-mono text-[11px] transition",
                  entry.isDirectory && "cursor-not-allowed text-[var(--subtle-foreground)]",
                  selectedPath === entry.path
                    ? "bg-[var(--state-active)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
                title={entry.path}
              >
                {entry.isDirectory ? `${entry.name}/` : entry.name}
              </button>
            ))
          )}
        </div>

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
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]" title={file.path}>
                  {file.path}
                </span>
                {file.truncated ? (
                  <span className="shrink-0 rounded border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-1 py-px text-[9px] text-[var(--warning-text)]">
                    capped
                  </span>
                ) : null}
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
                <pre className="w-max min-w-full font-mono text-[11.5px] leading-[1.5] text-[var(--readback-foreground)]">
                  {renderedLines.map((line, i) => (
                    <div key={i} className="flex px-2 hover:bg-[var(--state-hover)]">
                      <span className="w-12 shrink-0 select-none pr-3 text-right text-[var(--subtle-foreground)]">
                        {i + 1}
                      </span>
                      <span className="whitespace-pre">{line.length > 0 ? line : " "}</span>
                    </div>
                  ))}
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