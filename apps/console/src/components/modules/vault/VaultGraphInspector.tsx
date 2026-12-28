/**
 * Graph RAG Neighborhood inspector (blueprint §7.3): the Sub Actions column
 * content when the Vault module is in Projects mode and a file node is
 * selected. Shows the node's cluster, degree stats, incoming/outgoing real
 * links, N-hop context peers (the server's ego-graph local-search seam), an
 * explicit "Open in Files panel" button, and — always working today — the
 * real `FilesTab` component bound to the selected project and driven by a
 * local `FileOpenRequest`, so a clicked node opens in a Files tab surface
 * without any App.tsx edits (blueprint §2 seam note).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUpRight, Compass, ExternalLink, Network } from "lucide-react";
import type { ProjectGraph, ProjectGraphContext, ProjectGraphNode } from "@noodlecup/domain";
import { api } from "../../../api.js";
import type { ModuleContext } from "../../../modules/types.js";
import { clusterColorVar } from "../../../lib/vaultGraph.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { FilesTab, type FileOpenRequest } from "../../panel/FilesTab.js";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function InspectorSection({
  title,
  icon,
  children,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h4 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
        {icon}
        {title}
      </h4>
      {children}
    </section>
  );
}

function LinkList({
  entries,
  onSelect,
  emptyText,
}: {
  entries: Array<{ path: string; kind: string; count: number }>;
  onSelect: (path: string) => void;
  emptyText: string;
}) {
  if (entries.length === 0) {
    return <p className="text-xs text-[var(--subtle-foreground)]">{emptyText}</p>;
  }
  return (
    <ul className="space-y-0.5">
      {entries.map((entry) => (
        <li key={`${entry.kind}:${entry.path}`}>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left text-[12px] text-[var(--file-accent)] hover:bg-[var(--state-hover)]"
            onClick={() => onSelect(entry.path)}
            title={`${entry.kind} ×${entry.count} — open in inspector`}
          >
            <span className="min-w-0 flex-1 truncate font-mono">{entry.path}</span>
            <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">×{entry.count}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function VaultGraphInspector({
  ctx,
  graph,
  node,
  onSelectNode,
}: {
  ctx: ModuleContext;
  graph: ProjectGraph;
  node: ProjectGraphNode | null;
  onSelectNode: (path: string) => void;
}): ReactNode {
  const [hops, setHops] = useState<1 | 2>(1);
  const [context, setContext] = useState<ProjectGraphContext | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [fileRequest, setFileRequest] = useState<FileOpenRequest | null>(null);
  const fileTokenRef = useRef(0);
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

  // Every selection opens the file: the embedded FilesTab (always-working
  // path today) and the shell seam when the ModuleContext provides it.
  useEffect(() => {
    if (!node) {
      setFileRequest(null);
      return;
    }
    fileTokenRef.current += 1;
    setFileRequest({ path: node.path, token: fileTokenRef.current, projectId: graph.projectId });
    ctx.onOpenFileInPanel?.(
      { raw: node.path, path: node.path, line: null, column: null, insideProject: true },
      { projectId: graph.projectId },
    );
  }, [node, graph.projectId, ctx.onOpenFileInPanel]);

  // N-hop ego-graph context (server-side local-search seam).
  useEffect(() => {
    if (!node) {
      setContext(null);
      setContextError(null);
      return;
    }
    let cancelled = false;
    setContextLoading(true);
    setContextError(null);
    void (async () => {
      try {
        const result = await api.projectGraphContext(graph.projectId, node.path, hops);
        if (!cancelled) setContext(result.ok ? result.data : null);
      } catch (e) {
        if (!cancelled) {
          setContext(null);
          setContextError(errText(e));
        }
      } finally {
        if (!cancelled) setContextLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [graph.projectId, node, hops]);

  if (!node) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-start gap-2 p-4">
        <Network className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm font-medium text-[var(--foreground)]">Graph RAG Neighborhood</p>
        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
          Click a file node in the Cluster Map to inspect its cluster, incoming/outgoing links, N-hop context peers,
          and open it in the Files panel.
        </p>
        <dl className="mt-2 w-full space-y-1 text-[11px] text-[var(--muted-foreground)]">
          <div className="flex justify-between gap-2">
            <dt>Files scanned</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{graph.stats.totalFiles}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Links</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{graph.stats.totalEdges}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Clusters</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{graph.clusters.length}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Isolated files</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{graph.stats.isolatedFiles}</dd>
          </div>
        </dl>
      </div>
    );
  }

  const incoming = graph.edges
    .filter((e) => e.target === node.id)
    .map((e) => ({ path: e.source, kind: e.kind, count: e.weight }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  const outgoing = graph.edges
    .filter((e) => e.source === node.id)
    .map((e) => ({ path: e.target, kind: e.kind, count: e.weight }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  const clusterIndex = node.clusterId === "" ? undefined : graph.clusters.findIndex((c) => c.id === node.clusterId);
  const cluster = clusterIndex === undefined || clusterIndex < 0 ? null : graph.clusters[clusterIndex];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {/* Identity + cluster */}
        <div className="flex min-w-0 items-start justify-between gap-2">
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--foreground)]" title={node.path}>
            {node.name}
          </h3>
          {cluster ? (
            <span
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
              title={`Cluster ${cluster.id} · dominant folder: ${cluster.dominantFolder || "(root)"}`}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: `var(${clusterColorVar(clusterIndex === undefined ? undefined : clusterIndex)})` }}
                aria-hidden
              />
              {cluster.label}
            </span>
          ) : (
            <Badge variant="muted">unclustered</Badge>
          )}
        </div>
        <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--subtle-foreground)]" title={node.path}>
          {node.path}
        </p>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
          <div className="flex justify-between gap-2">
            <dt>Degree</dt>
            <dd className="text-[var(--foreground)] tabular-nums">{node.degree}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>In / Out</dt>
            <dd className="text-[var(--foreground)] tabular-nums">
              {node.inDegree}/{node.outDegree}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Kind</dt>
            <dd className="text-[var(--foreground)]">{node.kind}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Size</dt>
            <dd className="text-[var(--foreground)] tabular-nums">
              {node.sizeBytes >= 1024 ? `${(node.sizeBytes / 1024).toFixed(1)} KB` : `${node.sizeBytes} B`}
            </dd>
          </div>
        </dl>

        <Button
          variant="outline"
          size="sm"
          className="mt-3 w-full justify-center"
          title="Open this file in the right-panel Files tab"
          onClick={() =>
            ctx.onOpenFileInPanel?.(
              { raw: node.path, path: node.path, line: null, column: null, insideProject: true },
              { projectId: graph.projectId },
            )
          }
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          Open in Files panel
        </Button>

        {/* N-hop context (local-search seam) */}
        <div className="mt-4">
          <InspectorSection
            title={`${hops}-hop context`}
            icon={<Compass className="h-3 w-3" aria-hidden />}
          >
            <div className="mb-1.5 flex items-center gap-1" role="group" aria-label="Context depth">
              {([1, 2] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={hops === h}
                  onClick={() => setHops(h)}
                  className={cn(
                    "cursor-pointer rounded px-1.5 py-0.5 text-[11px] transition",
                    hops === h
                      ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  {h} hop{h === 1 ? "" : "s"}
                </button>
              ))}
              {contextLoading ? <span className="text-[11px] text-[var(--subtle-foreground)]">Loading…</span> : null}
            </div>
            {contextError ? (
              <p className="text-xs text-[var(--destructive-text)]">{contextError}</p>
            ) : context && (context.neighbors.length > 0 || context.clusterPeers.length > 0) ? (
              <ul className="space-y-0.5">
                {context.neighbors.map((peer) => (
                  <li key={peer.id}>
                    <button
                      type="button"
                      className="w-full cursor-pointer truncate rounded px-1 py-0.5 text-left text-[12px] text-[var(--file-accent)] hover:bg-[var(--state-hover)]"
                      onClick={() => onSelectNode(peer.id)}
                      title={`${peer.path} — neighbor via the import/link graph`}
                    >
                      {peer.path}
                    </button>
                  </li>
                ))}
                {context.clusterPeers.length > 0 ? (
                  <li className="pt-1 text-[10px] tracking-wide text-[var(--subtle-foreground)] uppercase">
                    {context.clusterPeers.length} cluster peer{context.clusterPeers.length === 1 ? "" : "s"}
                  </li>
                ) : null}
                {context.clusterPeers.slice(0, 6).map((peer) => (
                  <li key={`peer:${peer.id}`}>
                    <button
                      type="button"
                      className="w-full cursor-pointer truncate rounded px-1 py-0.5 text-left text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]"
                      onClick={() => onSelectNode(peer.id)}
                      title={`${peer.path} — same cluster`}
                    >
                      {peer.path}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[var(--subtle-foreground)]">
                {contextLoading ? "Scanning neighborhood…" : "No linked files within this radius."}
              </p>
            )}
          </InspectorSection>
        </div>

        <div className="mt-4 space-y-4">
          <InspectorSection title="Incoming links" icon={<ArrowDownLeft className="h-3 w-3" aria-hidden />}>
            <LinkList entries={incoming} onSelect={onSelectNode} emptyText="No other file links here yet." />
          </InspectorSection>
          <InspectorSection title="Outgoing links" icon={<ArrowUpRight className="h-3 w-3" aria-hidden />}>
            <LinkList entries={outgoing} onSelect={onSelectNode} emptyText="This file has no outgoing links." />
          </InspectorSection>
        </div>
      </div>

      {/* The real right-panel Files tab component, bound to this project and
          driven by the selection (always-working open path today). */}
      <div className="h-[46%] min-h-[180px] shrink-0 border-t border-[var(--border-hairline)]">
        <FilesTab
          projectId={graph.projectId}
          openFileRequest={fileRequest}
          onError={onErrorRef.current}
        />
      </div>
    </div>
  );
}
