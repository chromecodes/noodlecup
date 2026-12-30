import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Link2,
  ListTree,
  Network,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { ProjectGraph, ProjectGraphNode, VaultFile, VaultSource, VaultTreeNode } from "@noodlecup/domain";
import { api } from "../../api.js";
import type { ModuleContext } from "../../modules/types.js";
import { findBacklinks, getHeadingOutline, outgoingLinks, type VaultFileContent } from "../../lib/vaultLinks.js";
import { compactPath } from "../../lib/projects.js";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";
import { Badge } from "../ui/badge.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { Input, Textarea } from "../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { MarkdownRenderer } from "../markdown/MarkdownRenderer.js";
import { VaultClusterGraph } from "./vault/VaultClusterGraph.js";
import { VaultGraphInspector } from "./vault/VaultGraphInspector.js";

export type VaultViewMode = "preview" | "split" | "edit";
export type VaultTabMode = "projects" | "markdown";

const SOURCE_OPTIONS: Array<{ value: VaultSource; label: string }> = [
  { value: "vault", label: "Vault" },
  { value: "scratch", label: "Scratch" },
  { value: "archive", label: "Archive" },
  { value: "project-docs", label: "Project Docs" },
];

interface VaultModuleState {
  vaultTab: VaultTabMode;
  setVaultTab: (tab: VaultTabMode) => void;
  graphProjectId: string | null;
  setGraphProjectId: (id: string | null) => void;
  graphSearch: string;
  setGraphSearch: (s: string) => void;
  graph: ProjectGraph | null;
  graphLoading: boolean;
  graphError: string | null;
  reloadGraph: (refresh?: boolean) => Promise<void>;
  selectedGraphNodeId: string | null;
  setSelectedGraphNodeId: (id: string | null) => void;
  selectedGraphNode: ProjectGraphNode | null;
  theme: string | undefined;
  projectCount: number;
  selectedProjectName: string | null;
  source: VaultSource;
  setSource: (s: VaultSource) => void;
  projectId: string | undefined;
  setProjectId: (id: string | undefined) => void;
  tree: VaultTreeNode | null;
  loading: boolean;
  search: string;
  setSearch: (s: string) => void;
  collapsed: Set<string>;
  toggleCollapsed: (path: string) => void;
  selectedPath: string | null;
  file: VaultFile | null;
  draft: string;
  setDraft: (s: string) => void;
  dirty: boolean;
  mode: VaultViewMode;
  setMode: (m: VaultViewMode) => void;
  openFile: (path: string) => Promise<void>;
  reloadTree: () => Promise<void>;
  saveFile: () => Promise<void>;
  archiveSelected: () => Promise<void>;
  restoreSelected: () => Promise<void>;
  deleteSelected: () => Promise<void>;
}

const VaultContext = createContext<VaultModuleState | null>(null);

function useVault(): VaultModuleState {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error("Vault slots must render inside VaultModuleProvider");
  return ctx;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function flattenFiles(node: VaultTreeNode | null): VaultTreeNode[] {
  if (!node) return [];
  const out: VaultTreeNode[] = [];
  const walk = (n: VaultTreeNode) => {
    if (n.type === "file") out.push(n);
    for (const child of n.children ?? []) walk(child);
  };
  for (const child of node.children ?? []) walk(child);
  return out;
}

/** Prune a tree to nodes matching the search (keeping ancestor directories). */
function filterTree(node: VaultTreeNode, needle: string): VaultTreeNode {
  const matches = (n: VaultTreeNode) =>
    n.name.toLowerCase().includes(needle) || n.path.toLowerCase().includes(needle);
  const prune = (n: VaultTreeNode): VaultTreeNode | null => {
    if (n.type === "file") return matches(n) ? n : null;
    const children = (n.children ?? []).map(prune).filter((c): c is VaultTreeNode => c !== null);
    return children.length > 0 || matches(n) ? { ...n, children } : null;
  };
  const children = (node.children ?? []).map(prune).filter((c): c is VaultTreeNode => c !== null);
  return { ...node, children };
}

export function VaultModuleProvider({ children, ctx }: { children: ReactNode; ctx: ModuleContext }) {
  const [vaultTab, setVaultTab] = useState<VaultTabMode>("projects");
  const [graphProjectId, setGraphProjectIdState] = useState<string | null>(() => ctx.projects[0]?.id ?? null);
  const [graphSearch, setGraphSearch] = useState("");
  const [graph, setGraph] = useState<ProjectGraph | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState<string | null>(null);
  const graphReqRef = useRef(0);

  const [source, setSourceState] = useState<VaultSource>("vault");
  const [projectId, setProjectId] = useState<string | undefined>(undefined);
  const [tree, setTree] = useState<VaultTreeNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<VaultFile | null>(null);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<VaultViewMode>("preview");
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;
  const projectsRef = useRef(ctx.projects);
  projectsRef.current = ctx.projects;

  const dirty = file !== null && draft !== file.content;

  // Default the graph & project-docs projects to the first known project.
  useEffect(() => {
    if (projectId === undefined && ctx.projects.length > 0) {
      setProjectId(ctx.projects[0]!.id);
    }
    if (ctx.projects.length === 0) {
      if (graphProjectId !== null) setGraphProjectIdState(null);
    } else if (!graphProjectId || !ctx.projects.some((p) => p.id === graphProjectId)) {
      setGraphProjectIdState(ctx.projects[0]!.id);
      setSelectedGraphNodeId(null);
    }
  }, [ctx.projects, projectId, graphProjectId]);

  const setGraphProjectId = useCallback((id: string | null) => {
    setGraphProjectIdState(id);
    setSelectedGraphNodeId(null);
  }, []);

  const reloadGraph = useCallback(async (refresh = false) => {
    if (!graphProjectId) {
      setGraph(null);
      setGraphError(null);
      return;
    }
    const seq = ++graphReqRef.current;
    setGraphLoading(true);
    setGraphError(null);
    try {
      const res = await api.projectGraph(graphProjectId, { refresh });
      if (seq !== graphReqRef.current) return;
      if (res.ok && res.data) {
        setGraph(res.data);
      } else {
        setGraph(null);
        setGraphError("Project graph endpoint unavailable on this server.");
      }
    } catch (e) {
      if (seq !== graphReqRef.current) return;
      setGraph(null);
      setGraphError(errText(e));
    } finally {
      if (seq === graphReqRef.current) setGraphLoading(false);
    }
  }, [graphProjectId]);

  useEffect(() => {
    if (vaultTab !== "projects") return;
    void reloadGraph(false);
  }, [vaultTab, reloadGraph]);

  const selectedGraphNode = useMemo(
    () => (graph && selectedGraphNodeId ? graph.nodes.find((n) => n.id === selectedGraphNodeId || n.path === selectedGraphNodeId) ?? null : null),
    [graph, selectedGraphNodeId],
  );

  const selectedProjectName = useMemo(
    () => (graphProjectId ? ctx.projects.find((p) => p.id === graphProjectId)?.name ?? null : null),
    [ctx.projects, graphProjectId],
  );

  const reloadTree = useCallback(async () => {
    setLoading(true);
    try {
      const t = await api.vaultTree(source, {
        projectId: source === "project-docs" ? projectId : undefined,
        includeArchived: source === "vault",
      });
      setTree(t);
    } catch (e) {
      onErrorRef.current?.(errText(e));
      setTree(null);
    } finally {
      setLoading(false);
    }
  }, [source, projectId]);

  useEffect(() => {
    void reloadTree();
  }, [reloadTree]);

  const setSource = useCallback((s: VaultSource) => {
    setSourceState(s);
    setSelectedPath(null);
    setFile(null);
    setDraft("");
  }, []);

  const openFile = useCallback(
    async (path: string) => {
      try {
        const f = await api.vaultFile(source, path, source === "project-docs" ? projectId : undefined);
        setFile(f);
        setDraft(f.content);
        setSelectedPath(f.path);
      } catch (e) {
        onErrorRef.current?.(errText(e));
      }
    },
    [source, projectId],
  );

  const toggleCollapsed = useCallback((path: string) => {
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const saveFile = useCallback(async () => {
    if (!file) return;
    try {
      const saved = await api.putVaultFile(file.source, file.path, draft, source === "project-docs" ? projectId : undefined);
      setFile(saved);
      await reloadTree();
    } catch (e) {
      onErrorRef.current?.(errText(e));
    }
  }, [file, draft, source, projectId, reloadTree]);

  const archiveSelected = useCallback(async () => {
    if (!file) return;
    try {
      await api.archiveVaultFile(file.source, file.path, {
        projectId: source === "project-docs" ? projectId : undefined,
        confirm: source === "project-docs",
      });
      setFile(null);
      setDraft("");
      setSelectedPath(null);
      await reloadTree();
    } catch (e) {
      onErrorRef.current?.(errText(e));
    }
  }, [file, source, projectId, reloadTree]);

  const restoreSelected = useCallback(async () => {
    if (!file) return;
    try {
      const result = await api.restoreVaultFile(file.path, {
        projectId: source === "project-docs" ? projectId : undefined,
        confirm: file.path.startsWith("project-docs/"),
      });
      setFile(null);
      setDraft("");
      setSelectedPath(null);
      await reloadTree();
      void result;
    } catch (e) {
      onErrorRef.current?.(errText(e));
    }
  }, [file, source, projectId, reloadTree]);

  const deleteSelected = useCallback(async () => {
    if (!file) return;
    try {
      await api.deleteVaultFile(file.source, file.path, {
        projectId: source === "project-docs" ? projectId : undefined,
        confirm: source === "project-docs",
      });
      setFile(null);
      setDraft("");
      setSelectedPath(null);
      await reloadTree();
    } catch (e) {
      onErrorRef.current?.(errText(e));
    }
  }, [file, source, projectId, reloadTree]);

  const value = useMemo<VaultModuleState>(
    () => ({
      vaultTab,
      setVaultTab,
      graphProjectId,
      setGraphProjectId,
      graphSearch,
      setGraphSearch,
      graph,
      graphLoading,
      graphError,
      reloadGraph,
      selectedGraphNodeId,
      setSelectedGraphNodeId,
      selectedGraphNode,
      theme: ctx.theme,
      projectCount: ctx.projects.length,
      selectedProjectName,
      source,
      setSource,
      projectId,
      setProjectId,
      tree,
      loading,
      search,
      setSearch,
      collapsed,
      toggleCollapsed,
      selectedPath,
      file,
      draft,
      setDraft,
      dirty,
      mode,
      setMode,
      openFile,
      reloadTree,
      saveFile,
      archiveSelected,
      restoreSelected,
      deleteSelected,
    }),
    [
      vaultTab, graphProjectId, setGraphProjectId, graphSearch, graph, graphLoading, graphError,
      reloadGraph, selectedGraphNodeId, selectedGraphNode, ctx.theme, ctx.projects.length, selectedProjectName,
      source, setSource, projectId, tree, loading, search, collapsed, toggleCollapsed, selectedPath,
      file, draft, dirty, mode, openFile, reloadTree, saveFile, archiveSelected, restoreSelected, deleteSelected,
    ],
  );

  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

// ---------------------------------------------------------------------------
// Module Nav Column
// ---------------------------------------------------------------------------

function TreeNodeRow({
  node,
  depth,
  selectedPath,
  collapsed,
  onToggle,
  onOpen,
}: {
  node: VaultTreeNode;
  depth: number;
  selectedPath: string | null;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const isDir = node.type === "directory";
  const isCollapsed = collapsed.has(node.path);
  const selected = node.path === selectedPath;
  return (
    <div>
      <button
        type="button"
        aria-expanded={isDir ? !isCollapsed : undefined}
        aria-current={selected ? "page" : undefined}
        onClick={() => (isDir ? onToggle(node.path) : onOpen(node.path))}
        style={{ paddingLeft: 8 + depth * 14 }}
        className={cn(
          "flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          selected
            ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
            : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
        )}
      >
        {isDir ? (
          isCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
          )
        ) : (
          <span className="w-3.5 shrink-0" aria-hidden />
        )}
        {isDir ? (
          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        ) : (
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
      </button>
      {isDir && !isCollapsed
        ? (node.children ?? []).map((child) => (
            <TreeNodeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              collapsed={collapsed}
              onToggle={onToggle}
              onOpen={onOpen}
            />
          ))
        : null}
    </div>
  );
}

export function VaultNavSlot({ ctx }: { ctx: ModuleContext }) {
  const {
    vaultTab, setVaultTab, graphProjectId, setGraphProjectId, graphSearch, setGraphSearch,
    graph, graphLoading, reloadGraph,
    source, setSource, projectId, setProjectId, tree, loading, search, setSearch,
    collapsed, toggleCollapsed, selectedPath, openFile, reloadTree,
  } = useVault();
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const visibleProjects = useMemo(() => {
    const needle = graphSearch.trim().toLowerCase();
    if (!needle) return ctx.projects;
    return ctx.projects.filter(
      (p) => p.name.toLowerCase().includes(needle) || p.rootPath.toLowerCase().includes(needle),
    );
  }, [ctx.projects, graphSearch]);

  const tabSwitcher = (
    <div className="px-3 pt-3 pb-1">
      <div
        className="grid grid-cols-2 gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5"
        role="tablist"
        aria-label="Vault mode"
      >
        {(
          [
            { id: "projects", label: "Projects" },
            { id: "markdown", label: "Markdown" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={vaultTab === tab.id}
            onClick={() => setVaultTab(tab.id)}
            className={cn(
              "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
              vaultTab === tab.id
                ? "bg-[var(--surface-raised)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  );

  if (vaultTab === "projects") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {tabSwitcher}
        <div className="flex items-center gap-1.5 px-3 pt-2 pb-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
              aria-hidden
            />
            <Input
              type="search"
              value={graphSearch}
              onChange={(e) => setGraphSearch(e.target.value)}
              placeholder="Filter projects…"
              aria-label="Filter projects"
              className="h-8 w-full pl-8 text-xs"
            />
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh project graph"
            title="Rescan project graph"
            disabled={!graphProjectId || graphLoading}
            onClick={() => void reloadGraph(true)}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", graphLoading && "animate-spin")} aria-hidden />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {ctx.projects.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-[var(--subtle-foreground)]">
              No projects yet. Add one from the thread sidebar to explore its linked file graph.
            </p>
          ) : visibleProjects.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-[var(--subtle-foreground)]">
              No projects match “{graphSearch.trim()}”.
            </p>
          ) : (
            <div className="space-y-0.5">
              {visibleProjects.map((project) => {
                const selected = project.id === graphProjectId;
                const activeStats = selected && graph?.projectId === project.id ? graph.stats : null;
                return (
                  <button
                    key={project.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => setGraphProjectId(project.id)}
                    title={project.rootPath}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      selected
                        ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                        : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Network
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          selected ? "text-[var(--primary)]" : "text-[var(--subtle-foreground)]",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{project.name}</span>
                    </div>
                    <div className="flex items-center gap-2 pl-5.5">
                      <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]">
                        {compactPath(project.rootPath)}
                      </span>
                      {activeStats ? (
                        <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {activeStats.totalFiles}f · {activeStats.totalEdges}e
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const visibleTree = useMemo(() => {
    if (!tree) return null;
    const needle = search.trim().toLowerCase();
    return needle ? filterTree(tree, needle) : tree;
  }, [tree, search]);

  const createNote = async () => {
    const raw = newName.trim();
    if (!raw) return;
    const path = raw.toLowerCase().endsWith(".md") ? raw : `${raw}.md`;
    setCreating(true);
    try {
      await api.putVaultFile(source, path, `# ${path.replace(/\.md$/i, "")}\n\n`, source === "project-docs" ? projectId : undefined);
      setNewOpen(false);
      setNewName("");
      await reloadTree();
      await openFile(path);
    } catch (e) {
      ctx.onError?.(errText(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tabSwitcher}
      <div className="space-y-2 px-3 pt-2 pb-2">
        <Select
          value={source}
          items={toSelectItems(SOURCE_OPTIONS)}
          onValueChange={(next) => {
            if (typeof next === "string" && SOURCE_OPTIONS.some((o) => o.value === next)) {
              setSource(next as VaultSource);
            }
          }}
        >
          <SelectTrigger aria-label="Vault source" className="h-8 text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SOURCE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {source === "project-docs" ? (
          ctx.projects.length > 0 ? (
            <Select
              value={projectId ?? ""}
              items={toSelectItems(ctx.projects.map((p) => ({ value: p.id, label: p.name })))}
              onValueChange={(next) => {
                if (typeof next === "string" && next.length > 0) setProjectId(next);
              }}
            >
              <SelectTrigger aria-label="Project" className="h-8 text-[13px]">
                <SelectValue placeholder="Select project" />
              </SelectTrigger>
              <SelectContent>
                {ctx.projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-xs text-[var(--subtle-foreground)]">No projects yet.</p>
          )
        ) : null}
        <div className="flex items-center gap-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files…"
            aria-label="Search vault files"
            className="h-7 flex-1 border-transparent bg-transparent px-1 shadow-none"
          />
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="w-full justify-start"
          disabled={source === "archive"}
          title={source === "archive" ? "Cannot create notes in the archive" : "Create a new markdown note"}
          onClick={() => setNewOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          <span>New Note</span>
        </Button>
        {source === "project-docs" ? (
          <Badge variant="warning">project docs — archive/delete need confirmation</Badge>
        ) : null}
        {source === "archive" ? <Badge variant="muted">archive — restores are reversible</Badge> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {loading ? (
          <p className="px-2 py-1 text-xs text-[var(--muted-foreground)]">Loading tree…</p>
        ) : !visibleTree || (visibleTree.children ?? []).length === 0 ? (
          <p className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">
            {search ? "No files match." : "No files here yet."}
          </p>
        ) : (
          visibleTree.children?.map((child) => (
            <TreeNodeRow
              key={child.path}
              node={child}
              depth={0}
              selectedPath={selectedPath}
              collapsed={collapsed}
              onToggle={toggleCollapsed}
              onOpen={(p) => void openFile(p)}
            />
          ))
        )}
      </div>
      <Dialog open={newOpen} onOpenChange={(open) => { if (!open) setNewOpen(false); }}>
        <DialogContent title="New Note" onClose={() => setNewOpen(false)} className="max-w-sm">
          <div className="flex flex-col gap-3">
            <Input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void createNote();
              }}
              placeholder="note-name"
              aria-label="Note name"
            />
            <p className="text-xs text-[var(--muted-foreground)]">
              Creates <span className="font-mono">{newName.trim() ? `${newName.trim().replace(/\.md$/i, "")}.md` : "….md"}</span> in
              {" "}{SOURCE_OPTIONS.find((o) => o.value === source)?.label}.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setNewOpen(false)}>
                Cancel
              </Button>
              <Button variant="default" size="sm" disabled={creating || !newName.trim()} onClick={() => void createNote()}>
                {creating ? "Creating…" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Universal rule (blueprint §1.4): the module title no longer sits in the
 * Module Nav Column header — it lives on the Module Workspace Column header.
 * The Nav header slot stays empty & calm. (Vault search intentionally stays
 * in the Nav body — only Notes gets the footer-search treatment for now.)
 */
export function VaultNavHeaderSlot() {
  return null;
}

export function VaultNavFooterSlot() {
  const { vaultTab, projectCount, graph, tree, source } = useVault();
  if (vaultTab === "projects") {
    return (
      <span>
        {projectCount} project{projectCount === 1 ? "" : "s"}
        {graph ? ` · ${graph.stats.totalFiles} files · ${graph.stats.totalEdges} links · ${graph.clusters.length} clusters` : ""}
      </span>
    );
  }
  const files = flattenFiles(tree);
  const bytes = files.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0);
  const label = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
  return (
    <span>
      {files.length} file{files.length === 1 ? "" : "s"} · {label} · {source}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

export function VaultWorkspaceHeaderSlot() {
  const {
    vaultTab, selectedProjectName, graph, graphLoading, reloadGraph,
    source, file, draft, mode, setMode, dirty, saveFile, archiveSelected, restoreSelected, deleteSelected,
  } = useVault();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (vaultTab === "projects") {
    return (
      <div className="flex w-full flex-wrap items-center gap-2 px-3 py-1">
        <span className="shrink-0 text-[13px] font-semibold text-[var(--foreground)]">Vault</span>
        {selectedProjectName ? (
          <span className="truncate text-[13px] text-[var(--muted-foreground)]">· {selectedProjectName}</span>
        ) : null}
        {graph ? (
          <div className="ml-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">
              {graph.stats.totalFiles} files
            </Badge>
            <Badge variant="outline">
              {graph.stats.totalEdges} links
            </Badge>
            <Badge variant="outline">
              {graph.clusters.length} clusters
            </Badge>
            {graph.truncated ? (
              <Badge variant="warning" title="Scan capped for responsiveness">
                Capped
              </Badge>
            ) : null}
          </div>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            variant="secondary"
            size="xs"
            disabled={!selectedProjectName || graphLoading}
            onClick={() => void reloadGraph(true)}
          >
            <RefreshCw className={cn("h-3 w-3", graphLoading && "animate-spin")} aria-hidden />
            <span>Rescan</span>
          </Button>
        </div>
      </div>
    );
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const modeButton = (m: VaultViewMode, label: string) => (
    <button
      key={m}
      type="button"
      aria-pressed={mode === m}
      onClick={() => setMode(m)}
      className={cn(
        "cursor-pointer rounded-md px-2.5 py-1 text-xs transition",
        mode === m
          ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
          : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex w-full flex-wrap items-center gap-2 px-3 py-1">
      {/* Universal rule (blueprint §1.4): module title on the left of the
          Module Workspace Column header, active file path beside it. */}
      <span className="shrink-0 text-[13px] font-semibold text-[var(--foreground)]">Vault</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
        <span className="shrink-0 text-[var(--subtle-foreground)]">{source}/</span>
        <span className="min-w-0 truncate font-medium text-[var(--foreground)]" title={file?.path}>
          {file?.path ?? "No file selected"}
        </span>
        {dirty ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]"
            title="Unsaved changes"
            aria-label="Unsaved changes"
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-[var(--border-hairline)] p-0.5" role="group" aria-label="View mode">
        {modeButton("preview", "Preview")}
        {modeButton("split", "Split")}
        {modeButton("edit", "Edit")}
      </div>
      {file ? <CopyButton text={draft} label="Copy file content" showLabel /> : null}
      {dirty ? (
        <Button variant="default" size="xs" disabled={busy} onClick={() => void run(saveFile)}>
          Save
        </Button>
      ) : null}
      {file && source !== "archive" ? (
        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          title={source === "project-docs" ? "Archive (confirmation required)" : "Archive file (reversible)"}
          onClick={() => void run(archiveSelected)}
        >
          <Archive className="h-3 w-3" /> Archive
        </Button>
      ) : null}
      {file && source === "archive" ? (
        <Button variant="outline" size="xs" disabled={busy} onClick={() => void run(restoreSelected)}>
          <ArchiveRestore className="h-3 w-3" /> Restore
        </Button>
      ) : null}
      {file ? (
        <Button variant="destructive" size="xs" disabled={busy} onClick={() => setDeleteOpen(true)}>
          <Trash2 className="h-3 w-3" /> Delete
        </Button>
      ) : null}
      <Dialog open={deleteOpen} onOpenChange={(open) => { if (!open) setDeleteOpen(false); }}>
        <DialogContent title="Delete file permanently?" onClose={() => setDeleteOpen(false)} className="max-w-sm">
          <p className="text-sm text-[var(--muted-foreground)]">
            Permanently delete <span className="font-mono text-[var(--foreground)]">{file?.path}</span>? For a
            reversible removal, use Archive instead.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={busy}
              onClick={() => {
                setDeleteOpen(false);
                void run(deleteSelected);
              }}
            >
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function VaultWorkspaceSlot() {
  const {
    vaultTab, projectCount, graphProjectId, graph, graphLoading, graphError,
    reloadGraph, selectedGraphNodeId, setSelectedGraphNodeId, theme,
    file, draft, setDraft, mode, dirty, saveFile,
  } = useVault();

  if (vaultTab === "projects") {
    if (projectCount === 0 || !graphProjectId) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center md:px-6">
          <Network className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
          <p className="text-sm text-[var(--muted-foreground)]">Add a project to visualize its linked file graph.</p>
          <p className="max-w-sm text-xs text-[var(--subtle-foreground)]">
            Switch to the Markdown tab in the left panel anytime to browse or edit your local Vault, Scratch, and
            Archive notes.
          </p>
        </div>
      );
    }
    if (graphError) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center md:px-6">
          <p className="text-sm text-[var(--destructive-text)]">{graphError}</p>
          <Button variant="secondary" size="sm" onClick={() => void reloadGraph(true)}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            <span>Retry</span>
          </Button>
        </div>
      );
    }
    if (!graph && graphLoading) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center md:px-6">
          <RefreshCw className="h-5 w-5 animate-spin text-[var(--subtle-foreground)]" aria-hidden />
          <p className="text-xs text-[var(--muted-foreground)]">Scanning project files and links…</p>
        </div>
      );
    }
    if (!graph) return null;
    return (
      <VaultClusterGraph
        graph={graph}
        selectedNodeId={selectedGraphNodeId}
        onSelectNode={(node) => setSelectedGraphNodeId(node?.id ?? null)}
        onRefresh={() => void reloadGraph(true)}
        refreshing={graphLoading}
        theme={theme}
      />
    );
  }

  if (!file) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center md:px-6">
        <FileText className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">Select a file in the Module Nav Column to preview it.</p>
        <p className="max-w-sm text-xs text-[var(--subtle-foreground)]">
          Markdown renders with the shared MarkdownRenderer (mermaid, charts, math, callouts, tables). Use Edit or
          Split to change the text; Ctrl+S saves.
        </p>
      </div>
    );
  }

  const editor = (
    <div className="flex min-h-0 flex-1 flex-col">
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void saveFile();
          }
        }}
        aria-label="Markdown editor"
        spellCheck={false}
        className="min-h-0 flex-1 resize-none font-mono text-[13px] leading-relaxed"
      />
      <p className="flex shrink-0 items-center gap-1.5 px-1 py-1.5 text-[11px] text-[var(--subtle-foreground)]">
        {dirty ? (
          <>
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" aria-hidden /> Unsaved changes — Ctrl+S to save
          </>
        ) : (
          "Saved"
        )}
      </p>
    </div>
  );

  const preview = (
    <div className="md-body min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-5 md:py-4">
      <MarkdownRenderer text={draft} />
    </div>
  );

  if (mode === "edit") return <div className="flex min-h-0 flex-1 flex-col p-3">{editor}</div>;
  if (mode === "split") {
    return (
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-hairline)] md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="flex min-h-0 flex-col">{preview}</div>
        <div className="flex min-h-0 flex-col p-3">{editor}</div>
      </div>
    );
  }
  return preview;
}

// ---------------------------------------------------------------------------
// Module Sub Actions Column — File Inspector
// ---------------------------------------------------------------------------

export function VaultSubActionsSlot({ ctx }: { ctx: ModuleContext }) {
  const {
    vaultTab, graph, selectedGraphNode, setSelectedGraphNodeId,
    source, projectId, tree, file, draft, openFile,
  } = useVault();
  const [allFiles, setAllFiles] = useState<VaultFileContent[]>([]);
  const loadSeq = useRef(0);

  // Fetch sibling file contents (bounded) so backlinks can be computed honestly.
  useEffect(() => {
    if (vaultTab !== "markdown") return;
    const seq = ++loadSeq.current;
    const flat = flattenFiles(tree).filter((f) => /\.(md|markdown|txt)$/i.test(f.name)).slice(0, 80);
    if (flat.length === 0) {
      setAllFiles([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const contents: VaultFileContent[] = [];
      for (const f of flat) {
        if (cancelled || seq !== loadSeq.current) return;
        try {
          const loaded = await api.vaultFile(source, f.path, source === "project-docs" ? projectId : undefined);
          contents.push({ path: loaded.path, content: loaded.content });
        } catch {
          /* unreadable files simply do not participate in backlinks */
        }
      }
      if (!cancelled && seq === loadSeq.current) setAllFiles(contents);
    })();
    return () => {
      cancelled = true;
    };
  }, [tree, source, projectId]);

    if (vaultTab === "projects") {
      if (!graph) {
        return (
          <div className="p-4 text-xs text-[var(--subtle-foreground)]">
            Select a project to inspect its graph neighborhood and linked files.
          </div>
        );
      }
      return (
        <VaultGraphInspector
          ctx={ctx}
          graph={graph}
          node={selectedGraphNode}
          onSelectNode={(path) => setSelectedGraphNodeId(path)}
        />
      );
    }

  if (!file) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-start gap-2 p-4">
        <ListTree className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm font-medium text-[var(--foreground)]">File Inspector</p>
        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
          Open a file to see its outline, word/line/byte counts, modified time, wiki-links, and backlinks.
        </p>
      </div>
    );
  }

  const outline = getHeadingOutline(draft);
  const paths = allFiles.map((f) => f.path);
  const links = outgoingLinks(draft, paths.length > 0 ? paths : flattenFiles(tree).map((f) => f.path));
  const backlinks = findBacklinks(
    allFiles.length > 0 ? allFiles : [{ path: file.path, content: draft }],
    file.path,
  );
  void ctx;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div>
        <h3 className="truncate text-sm font-semibold text-[var(--foreground)]" title={file.path}>
          {file.path}
        </h3>
        <dl className="mt-2 space-y-1 text-[11px] text-[var(--muted-foreground)]">
          <div className="flex justify-between gap-2">
            <dt>Words</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{file.words}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Lines</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{file.lines}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Bytes</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{file.sizeBytes}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Modified</dt>
            <dd className="text-[var(--foreground)]">{new Date(file.modifiedAt).toLocaleString()}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Source</dt>
            <dd className="text-[var(--foreground)]">{file.source}</dd>
          </div>
        </dl>
      </div>

      <section aria-label="Outline">
        <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Outline
        </h4>
        {outline.length === 0 ? (
          <p className="text-xs text-[var(--subtle-foreground)]">No headings.</p>
        ) : (
          <ul className="space-y-0.5">
            {outline.map((entry, i) => (
              <li
                key={`${entry.level}-${entry.title}-${i}`}
                className="truncate text-[13px] text-[var(--muted-foreground)]"
                style={{ paddingLeft: (entry.level - 1) * 12 }}
                title={entry.title}
              >
                {entry.title}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Wiki-links">
        <h4 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          <Link2 className="h-3 w-3" aria-hidden /> Wiki-links
        </h4>
        {links.length === 0 ? (
          <p className="text-xs text-[var(--subtle-foreground)]">No [[wiki-links]] in this file.</p>
        ) : (
          <ul className="space-y-0.5">
            {links.map((link, i) => (
              <li key={`${link.raw}-${i}`}>
                {link.resolvedPath ? (
                  <button
                    type="button"
                    className="cursor-pointer text-[13px] text-[var(--file-accent)] hover:underline"
                    onClick={() => void openFile(link.resolvedPath!)}
                    title={`Open ${link.resolvedPath}`}
                  >
                    {link.alias ?? link.target}
                  </button>
                ) : (
                  <span className="text-[13px] text-[var(--muted-foreground)]">
                    {link.alias ?? link.target}{" "}
                    <span className="text-[var(--subtle-foreground)]">(unresolved)</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Backlinks">
        <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Backlinks
        </h4>
        {backlinks.length === 0 ? (
          <p className="text-xs text-[var(--subtle-foreground)]">No other file links here yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {backlinks.map((backlink) => (
              <li key={backlink.path}>
                <button
                  type="button"
                  className="cursor-pointer text-[13px] text-[var(--file-accent)] hover:underline"
                  onClick={() => void openFile(backlink.path)}
                >
                  {backlink.path}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function VaultSubActionsHeaderSlot() {
  const { vaultTab } = useVault();
  return (
    <span className="text-[13px] font-semibold text-[var(--foreground)]">
      {vaultTab === "projects" ? "Graph Inspector" : "File Inspector"}
    </span>
  );
}
