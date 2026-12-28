# Graph RAG & Graph Datasets — Research for the Noodlecup Vault Cluster Map

Status: research phase (Phase 1 of 3) for the Vault module rebuild.
Companion blueprint: `docs/vault-cluster-map-blueprint.md`.
Scope of this document: how Graph RAG works end-to-end, how graph datasets are
modeled/represented/stored, and how both map onto Noodlecup's Vault module
(shipped today) and its future agent-facing Graph RAG MCP tool.

All pipeline claims below are grounded in the primary sources cited inline
(Microsoft GraphRAG paper + docs, LightRAG paper, MultiHop-RAG paper). Noodlecup
implementation claims describe this repository.

---

## 1. How Graph RAG works end-to-end

### 1.1 Why plain RAG fails and graphs help

Baseline RAG embeds chunks and retrieves top-k by vector similarity. It answers
local questions ("what does file X import?") reasonably well but fails at two
classes of questions:

- **Global questions** ("what are the main themes of this codebase?") — these
  are query-focused summarization (QFS) tasks, not retrieval tasks; no single
  chunk contains the answer. This is the core motivation of Microsoft GraphRAG
  (Edge et al., 2024, arXiv:2404.16130): use an LLM to build a graph index in
  two stages — derive an entity knowledge graph from source documents, then
  pre-generate **community summaries** for groups of closely-related entities.
- **Multi-hop questions** ("which tests cover the code changed by this module,
  transitively?") — evidence is spread over several documents that no flat
  top-k retrieval surfaces together. MultiHop-RAG (Tang et al., 2024,
  arXiv:2401.15391) was built precisely because existing RAG systems perform
  unsatisfactorily on such queries.

A graph turns "relationships" into first-class data, so both classes become
graph traversals plus generation instead of pure similarity search.

### 1.2 The canonical pipeline stages (Microsoft GraphRAG)

The GraphRAG indexing pipeline (microsoft.github.io/graphrag, "Indexing →
Overview") is a configurable dataflow whose standard pipeline:

1. **Chunking** — documents are split into text units (tokens-bounded windows,
   with overlap). Chunking strategy is a first-class config: chunk size trades
   extraction quality (small chunks → finer entities) against LLM cost.
2. **Entity & relation extraction** — per chunk, an LLM extracts entities
   (typed: person, organization, technology…), relationships between them, and
   claims. Multiple mentions of the same entity are merged (fuzzy name +
   description consolidation). Graph edges accumulate `weight` (mention count)
   and `description` merging.
3. **Graph construction** — the extracted entity/relation records become a
   property graph (nodes with labels + descriptions; typed, weighted edges).
   The pipeline supports custom graph inputs too ("Custom Graphs" docs page),
   i.e. the extraction step is replaceable — which is exactly what a code
   repository does differently (see §1.4).
4. **Community detection** — hierarchical clustering of the entity graph with
   the **Leiden algorithm** (community detection at multiple resolution
   levels), producing nested communities (see §1.5 for algorithm options).
5. **Community summaries** — for every community at every level, an LLM
   generates a summary/report. These pre-generated summaries are the key
   index artifact for global questions.
6. **Embeddings** — entity descriptions (and text units) are embedded into a
   vector store, enabling dense retrieval over graph elements.

Outputs are stored as Parquet tables by default; embeddings go to the
configured vector store.

### 1.3 Extraction: AST/regex vs LLM

| Approach | Cost | Determinism | Best for |
|---|---|---|---|
| Regex / lightweight parsers | ~free | fully deterministic | mechanical links: imports, includes, markdown links, wikilinks |
| AST parsing (ts-morph, tree-sitter) | cheap–moderate | deterministic | precise symbol-level edges, re-exports, call graphs |
| LLM extraction | expensive | non-deterministic | semantic entities/concepts in prose (docs, issues, meeting notes) |

Codebases are unusual Graph RAG corpora: most of the interesting edges are
**mechanical** (import graph, re-exports, doc links) and are recoverable
exactly and cheaply without an LLM. LLM extraction adds value on prose-heavy
vaults (design docs, ADRs, research notes) where "entities" are concepts, not
symbols. Noodlecup's phase 1 therefore uses pure deterministic extraction
(imports / markdown links / wikilinks) — honest, reproducible, zero-cost — and
treats LLM-based semantic extraction as a future enrichment layer.

### 1.4 Graph construction for a code vault (what Noodlecup builds)

Node = real file inside the project root. Edge kinds (all derived from actual
file contents — never fabricated):

- `import` — static `import … from "…"`, `export … from "…"`, dynamic
  `import("…")`, `require("…")` (JS/TS: resolution over the real file set with
  extension mapping incl. `.js` → `.ts`/`.tsx` and `index.*`; Python: relative
  `from .pkg import …` / `import pkg.mod`), one edge per unique
  (source, target, kind).
- `markdown_link` — standard `[label](relative.md#anchor)` links in `.md`/`.mdx`.
- `wikilink` — Obsidian `[[target#heading|alias]]` resolved against the file
  set with extensionless basename/path semantics (mirrors
  `apps/console/src/lib/vaultLinks.ts`).

Edge `weight` starts at 1 (count of distinct reference sites); community
detection and ranking consume it.

### 1.5 Community detection: Leiden / Louvain / Label Propagation

- **Louvain** (Blondel et al., 2008): greedy modularity optimization, fast but
  can produce internally-disconnected communities.
- **Leiden** (Traag et al., 2019, Scientific Reports): refines Louvain with a
  refinement phase guaranteeing **connected communities**; what GraphRAG uses
  for hierarchical communities. Produces a dendrogram → hierarchical summaries.
- **Label Propagation** (Raghavan et al., 2007, Physical Review E): each node
  adopts the community label shared by the majority of its neighbors;
  near-linear O(m) per sweep. Plain LPA is randomized (random init order +
  tie-breaks), which is unacceptable for reproducible UI state.

**Noodlecup choice: deterministic weighted Label Propagation.** For ≤ a few
thousand file nodes it converges in a handful of sweeps; determinism is
achieved by (a) sweeping nodes in sorted id order, (b) max-weight neighbor
community with smallest-label tie-breaking, (c) fixed iteration cap (no
oscillation). Leiden/Louvain remain future options if hierarchical community
summaries (dendrograms) become a product requirement — that needs a modularity
objective, which plain label propagation does not optimize, so the blueprint
documents the swap point (`detectCommunities` is a pure function over
nodes+edges).

Isolated files (degree 0) cannot be meaningfully clustered: they stay
unclustered (`clusterId: ""`) and are counted in `stats.isolatedFiles`.

### 1.6 Local search vs global search

- **Local search (entity-based reasoning)** — GraphRAG's local search combines
  structured graph data with unstructured source text: the query (or a seed
  entity) is matched against entity-description embeddings, the matched
  entities' **N-hop neighborhoods** supply related entities, their relationships,
  and the text units mentioning them, which are ranked and filtered into the
  LLM context. This is an **ego-graph retrieval**: given a center, expand k
  hops, weight by centrality (e.g. Personalized PageRank from the center, or
  simpler degree weighting), and surface the highest-ranked neighborhood
  content.
- **Global search (whole-dataset reasoning)** — map-reduce over **community
  summaries**: each community report generates a partial answer to the query
  (scored by usefulness), then partials are reduced into the final answer.
  Scales to corpus-wide "what are the main themes?" questions because the
  expensive summarization happened at index time.
- **DRIFT search** (GraphRAG docs): hybrid that starts from community-level
  insights and drills down into local structure — bridging the two.

**Noodlecup mapping:**

- `GET /api/projects/:id/graph/context?path=…&hops=1|2` is the **local search
  seam**: an N-hop ego graph with a deterministic degree/weight ranking
  (Personalized PageRank is the documented upgrade path once edge weights
  carry more signal).
- The Cluster Map's community grouping + cluster labels (dominant folder) are
  the **global search seam**: today rendered as hulls/labels in the map, and
  tomorrow summarizable for an agent-facing "what is this area of the repo
  about?" tool.

### 1.7 Hybrid retrieval (dense + FTS + graph)

Production Graph RAG systems rarely rely on the graph alone. The standard
combination: BM25/FTS lexical recall + dense vector recall + graph expansion
(rerank seeds by their graph neighborhood: PPR from the matched entities, or
k-hop co-occurrence). LightRAG (Guo et al., 2024, arXiv:2410.05779) formalizes
**dual-level retrieval** — low-level (specific entities/details) and
high-level (topics/themes) — and integrates graph structure with vector
representations, plus an **incremental update algorithm** that merges new data
without re-indexing the corpus.

### 1.8 Incremental updates on file change

Full rebuilds are cheap at file-graph scale (scan + parse ≤ 1500 files ≈ tens
of ms server-side), which is why Noodlecup phase 1 uses a **60s in-memory TTL
cache with explicit `?refresh=1` bypass** instead of incremental maintenance.
The documented incremental strategy (for the SQLite phase, §3.2): on
`fs.watch`/git event for file F — re-extract edges for F, upsert/delete rows
where `source = F` (edges are keyed by source, so replacement is atomic),
recompute degree columns, and re-run label propagation (or the future Leiden)
only over the connected component containing F. LightRAG's incremental merge
algorithm is the reference for the chunk-level version of this.

---

## 2. How graph datasets are modeled & represented

### 2.1 Property Graph vs RDF/triples

- **Property graph** (what GraphRAG, Neo4j, and Noodlecup use): nodes carry
  labels + arbitrary properties; edges are typed, directed, and can carry
  properties (weight). Natural fit for file graphs: `(:File {path, ext})-[:IMPORTS {weight}]->(:File)`.
- **RDF/triples**: subject–predicate–object statements with IRIs; best for
  open-world linked data + SPARQL. Heavier machinery than a local-first file
  graph needs; triple stores would add an external service for no benefit here.

### 2.2 In-memory / wire representations

- **Adjacency list**: `Map<nodeId, {to, kind, weight}[]>` — the natural
  traversal shape; used internally by the server builder and by
  `buildNeighborhood` in the console.
- **CSR (compressed sparse row)**: flat `colIndex[]` + `rowPtr[]` arrays —
  O(1)-indirection, cache-friendly, ideal for large static graphs (PAGERANK
  loops); overkill at ≤1500 nodes but documented as the memory layout for any
  future CPU-bound simulation/ranking over bigger graphs.
- **Node-link JSON** (`{ nodes: [...], edges: [...] }`): the d3/networkx
  node-link data format. This is Noodlecup's wire format — `ProjectGraphSchema`
  is exactly a node-link document with `clusters` and `stats` added. It is
  trivially serializable, diffable, and canvas-renderable.
- **GraphML / JSON-LD**: interchange formats for external tooling (yEd,
  Gephi, linked-data consumers). Not needed for phase 1; noted as export
  options for the future MCP tool (`exportGraph(format: "node-link" | "graphml")`).

### 2.3 Code-dependency graph schema (edge kinds)

Standard repo-graph edge vocabulary used across sourcegraph-style code intel
and repo-level dependency datasets: `imports` (static), `re_exports`,
`markdown_link`, `wikilink`, `test_covers` (test file → covered module by
naming convention), `includes` (C/C++). Noodlecup phase 1 ships the first
three plus `wikilink`; `test_covers` (test files importing a module →
annotation edge) is a pure post-processing step over the same import edges and
is listed as a future enrichment in the blueprint.

### 2.4 Evaluation benchmarks & datasets

- **Microsoft GraphRAG** (arXiv:2404.16130) — global-sensemaking QFS over
  1M-token podcast corpora; the reference architecture.
- **LightRAG** (arXiv:2410.05779) — dual-level retrieval, incremental updates,
  open-source (github.com/HKUDS/LightRAG).
- **MultiHop-RAG** (arXiv:2401.15391) — benchmark: KB + multi-hop queries +
  ground-truth evidence; showed flat RAG underperforms on multi-hop.
- **Repo-level dependency graphs** — e.g. the import-graph datasets used by
  code-search/tooling research; no standard benchmark exists for "file-level
  repo graph quality", so Noodlecup validates by **construction honesty**
  (every edge traces to a real reference in a real file — enforced by tests)
  rather than a relevance metric.

### 2.5 Local-first storage options

| Option | Pros | Cons | Verdict for Noodlecup |
|---|---|---|---|
| In-memory node-link JSON + TTL cache | zero deps, zero migrations, fast enough at ≤1500 files | lost on restart (irrelevant — rebuilt in ms) | **phase 1 (shipped)** |
| SQLite `graph_nodes` / `graph_edges` / `graph_communities` (+ FTS5 over node names/paths) | persistent, queryable, incremental updates, FTS search; stays local-first (no server) | migrations + write path | **phase 2 (documented schema in blueprint §8)** |
| Neo4j / external graph DB | Cypher, mature algorithms | external service, violates local-first | rejected |
| sqlite-vec embeddings | dense retrieval next to FTS5 | adds model download | phase 3 |

Future SQLite persistence schema (all inside `packages/db/`, zero SQL
elsewhere — recorded here and in blueprint §8):

```sql
CREATE TABLE IF NOT EXISTS graph_nodes (
  project_id TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL,
  folder TEXT NOT NULL, ext TEXT NOT NULL, kind TEXT NOT NULL,
  size_bytes INTEGER NOT NULL, degree INTEGER NOT NULL,
  in_degree INTEGER NOT NULL, out_degree INTEGER NOT NULL,
  cluster_id TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE TABLE IF NOT EXISTS graph_edges (
  project_id TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
  kind TEXT NOT NULL, weight INTEGER NOT NULL,
  PRIMARY KEY (project_id, source, target, kind)
);
CREATE TABLE IF NOT EXISTS graph_communities (
  project_id TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL,
  node_count INTEGER NOT NULL, dominant_folder TEXT NOT NULL,
  hub_node_id TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, id)
);
-- FTS5 (external-content) over graph_nodes for local-search name/path recall:
CREATE VIRTUAL TABLE IF NOT EXISTS graph_nodes_fts USING fts5(
  path, name, content='graph_nodes', content_rowid='rowid', tokenize='porter'
);
```

---

## 3. Architecture mapping to Noodlecup

### 3.1 What ships now (phase 1, this worktree)

1. **Server** (`apps/server/src/runtime/project-graph.ts` + route helper):
   strict root-containment walker (skip dirs, symlink-escape rejection via
   `realpath`, binary/oversize skip, `maxFiles` cap clamped to [50, 1500]) →
   deterministic extractors (`import` / `markdown_link` / `wikilink`) over the
   real file set → weighted label-propagation communities with folder-based
   labels and highest-degree hubs → node-link `ProjectGraph` + N-hop
   `ProjectGraphContext` (local-search seam) + 60s TTL cache.
2. **Console** (`apps/console/src/lib/vaultGraph.ts`): pure, React-free
   helpers — deterministic seeded force-directed `computeClusterLayout`
   (grid-accelerated repulsion, spring edges, cluster cohesion, center
   gravity, velocity damping; zero `Math.random`), `filterProjectGraph`,
   `buildNeighborhood`, `CLUSTER_COLOR_VARS` (only existing `--chart-*`
   tokens).
3. **UI** (`apps/console/src/components/modules/vault/`): Projects Nav Panel
   (all projects, search, honest node/edge counts) + Obsidian-style
   interactive Cluster Map on HTML5 canvas (pan/zoom/drag/hover
   highlight/search/edge-kind toggles/hide-isolated/fit/refresh; colors
   resolved live from CSS custom properties so all four themes incl.
   `mono-dark`/`mono-light` stay correct) + Graph RAG Neighborhood inspector
   in the Sub Actions column; clicking a node opens the real `FilesTab`
   (read-only project file manager + viewer, the same component the
   right-panel Files tab uses) and calls `ctx.onOpenFileInPanel` when the
   shell provides that seam.
4. **Zero SQL, zero migrations, zero LLM calls** — the whole thing is a pure
   filesystem scan + in-memory cache + pure algorithms.

### 3.2 What comes next (documented, not built)

- **Phase 2 — persistence**: `graph_nodes` / `graph_edges` /
  `graph_communities` + `graph_nodes_fts` (schema §2.5) inside `packages/db/`;
  incremental per-file upserts on git/fs events (§1.8); cache invalidation by
  project mtime.
- **Phase 3 — semantic layer**: chunk-level extraction (ts-morph for
  symbol-precise edges; optional LLM pass for prose vaults), embeddings into
  `sqlite-vec`, hybrid retrieval (FTS5 + dense + graph expansion with
  Personalized PageRank), hierarchical community summaries (Leiden).
- **Phase 4 — agent Graph RAG MCP tool**: `graph_query` (local search: seed
  entity/path → ranked N-hop neighborhood with evidence), `graph_summarize`
  (global search: community-level map-reduce summary), `export_graph`
  (node-link/GraphML). These reuse the exact endpoints built here as their
  data source.

### 3.3 Honest limitations of the shipped phase

- File-level granularity only (no symbol/chunk nodes yet).
- Import resolution is set-based (resolves only against real project files);
  tsconfig `paths` aliases, workspace-external packages, and dynamic
  string-built imports are intentionally not edges (never fabricate).
- Label propagation finds flat communities, not modularity-optimal dendrograms.
- The Sub Actions column renders the file viewer via the real `FilesTab`
  component; the docked right-panel Files tab itself belongs to the chat
  module's panel in the current shell, so `ctx.onOpenFileInPanel` is consumed
  when present and the embedded `FilesTab` is the always-working path today.

## References

- Edge et al., *From Local to Global: A Graph RAG Approach to Query-Focused
  Summarization*, arXiv:2404.16130 (2024). https://arxiv.org/abs/2404.16130
- Microsoft GraphRAG documentation — Indexing Overview; Local Search; Global
  Search. https://microsoft.github.io/graphrag/
- Guo et al., *LightRAG: Simple and Fast Retrieval-Augmented Generation*,
  arXiv:2410.05779 (2024). https://arxiv.org/abs/2410.05779 ·
  https://github.com/HKUDS/LightRAG
- Tang et al., *MultiHop-RAG: Benchmarking Retrieval-Augmented Generation for
  Multi-Hop Queries*, arXiv:2401.15391 (2024). https://arxiv.org/abs/2401.15391
- Raghavan et al., *Near linear time algorithm to detect community structures
  in large-scale networks*, Phys. Rev. E 76 (2007) (label propagation).
- Traag et al., *From Louvain to Leiden: guaranteeing well-connected
  communities*, Scientific Reports 9 (2019).
- Blondel et al., *Fast unfolding of communities in large networks* (2008)
  (Louvain).
