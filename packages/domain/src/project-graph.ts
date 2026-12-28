/**
 * Project file-graph schemas (Graph RAG phase 1 — blueprint §3): a real
 * file-level dependency graph for one project (imports, markdown links,
 * wikilinks), deterministic communities, and the N-hop ego-graph context
 * used by the Vault Cluster Map's local-search seam.
 *
 * Wire format is node-link JSON ({ nodes, edges }) plus `clusters` and
 * `stats` — see docs/graph-rag-and-vault-graph-research.md §2.2. Zero SQL,
 * zero LLM: every node/edge is derived from actual project files.
 */
import { z } from "zod";

/** Kinds of derived edges — mechanical references only, never fabricated. */
export const ProjectGraphEdgeKindSchema = z.enum(["import", "markdown_link", "wikilink"]);
export type ProjectGraphEdgeKind = z.infer<typeof ProjectGraphEdgeKindSchema>;

/** Coarse file category driving icons/filters (data-driven from extension). */
export const ProjectGraphNodeKindSchema = z.enum(["code", "markdown", "config", "asset", "other"]);
export type ProjectGraphNodeKind = z.infer<typeof ProjectGraphNodeKindSchema>;

/** One real file inside the project root. `id` === project-relative path. */
export const ProjectGraphNodeSchema = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string(),
  /** Deepest directory containing the file, "" for root-level files. */
  folder: z.string(),
  /** Lowercase extension including the leading dot; "" when none. */
  ext: z.string(),
  kind: ProjectGraphNodeKindSchema,
  sizeBytes: z.number(),
  /** Community id ("c0", "c1", …) or "" when isolated/unclustered. */
  clusterId: z.string(),
  clusterLabel: z.string(),
  degree: z.number(),
  inDegree: z.number(),
  outDegree: z.number(),
});
export type ProjectGraphNode = z.infer<typeof ProjectGraphNodeSchema>;

/** One directed, weighted reference between two real files. */
export const ProjectGraphEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  kind: ProjectGraphEdgeKindSchema,
  /** Distinct reference sites contributing to this edge (>= 1). */
  weight: z.number(),
});
export type ProjectGraphEdge = z.infer<typeof ProjectGraphEdgeSchema>;

/** A detected community (weighted label propagation, blueprint §4.3). */
export const ProjectGraphClusterSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** Always >= 2 — singleton "communities" stay unclustered. */
  nodeCount: z.number(),
  dominantFolder: z.string(),
  hubNodeId: z.string(),
});
export type ProjectGraphCluster = z.infer<typeof ProjectGraphClusterSchema>;

export const ProjectGraphStatsSchema = z.object({
  totalFiles: z.number(),
  totalEdges: z.number(),
  isolatedFiles: z.number(),
  truncated: z.boolean(),
  scannedAt: z.number(),
});
export type ProjectGraphStats = z.infer<typeof ProjectGraphStatsSchema>;

/** Node-link graph document for one project (sorted nodes and edges). */
export const ProjectGraphSchema = z.object({
  projectId: z.string(),
  rootPath: z.string(),
  nodes: z.array(ProjectGraphNodeSchema),
  edges: z.array(ProjectGraphEdgeSchema),
  clusters: z.array(ProjectGraphClusterSchema),
  stats: ProjectGraphStatsSchema,
  /** True when the walker hit the file cap (honest partial scan). */
  truncated: z.boolean(),
});
export type ProjectGraph = z.infer<typeof ProjectGraphSchema>;

/**
 * N-hop ego graph around one file (Graph RAG local-search seam): neighbors
 * expanded to `hops`, the incident edges among center ∪ neighbors, and same-
 * cluster peers not already included.
 */
export const ProjectGraphContextSchema = z.object({
  center: z.string(),
  hops: z.number(),
  neighbors: z.array(ProjectGraphNodeSchema),
  edges: z.array(ProjectGraphEdgeSchema),
  clusterPeers: z.array(ProjectGraphNodeSchema),
});
export type ProjectGraphContext = z.infer<typeof ProjectGraphContextSchema>;
