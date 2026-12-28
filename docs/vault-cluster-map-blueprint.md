# Blueprint — Vault Cluster Map (Graph RAG Phase 1)

Status: implementation blueprint (Phase 2). Research grounding:
`docs/graph-rag-and-vault-graph-research.md`. This document is the contract the
implementation follows; deviations must update it first (no hot-fixes).

## 1. Goal & scope

Rebuild the Vault module into a two-mode module without losing any existing
feature:

- **Projects mode (new, default)** — a Projects Nav Panel (all Noodlecup
  projects, search, active highlight, honest node/edge counts once loaded) and
  an Obsidian-style interactive **Cluster Map** of the selected project's real
  file graph (imports, markdown links, wikilinks; communities via deterministic
  weighted label propagation). Clicking a file node opens it in the Files tab
  surface and selects it so the Sub Actions column shows its **Graph RAG
  Neighborhood**.
- **Notes mode (existing)** — the full current Vault experience (Vault /
  Scratch / Archive / Project Docs sources; browse, edit, preview, outline,
  wiki-links, backlinks, archive/restore/delete) unchanged.

Out of scope (future phases, documented in research §3.2): SQLite persistence,
embeddings, LLM extraction, MCP tool.

## 2. File plan & shared-seam rules

New files:

| File | Role |
|---|---|
| `packages/domain/src/project-graph.ts` | zod schemas + inferred types (§3) |
| `apps/server/src/runtime/project-graph.ts` | walker, extractors, clustering, cache, context builder |
| `apps/server/src/runtime/project-graph.test.ts` | synthetic-project tests |
| `apps/server/src/runtime/project-graph-routes.ts` | `registerProjectGraphRoutes(app, repos)` |
| `apps/console/src/lib/vaultGraph.ts` | pure graph helpers (§6) |
| `apps/console/src/lib/vaultGraph.test.ts` | helper tests |
| `apps/console/src/components/modules/vault/VaultClusterGraph.tsx` | canvas map |
| `apps/console/src/components/modules/vault/VaultGraphInspector.tsx` | neighborhood inspector + embedded FilesTab |

Edited files (minimal & additive):

- `packages/domain/src/index.ts` — one `export * from "./project-graph.js";`
- `apps/server/src/app.ts` — one import + one `registerProjectGraphRoutes(app, repos);` call
- `apps/console/src/api.ts` — two additive `api.*` methods
- `apps/console/src/modules/types.ts` — additive optional `onOpenFileInPanel?: OpenFileInPanelHandler` on `ModuleContext` (import of the existing type from `FileReferenceLink`)
- `apps/console/src/components/modules/VaultView.tsx` — provider gains nav-mode/graph/selection state; slots branch on mode; existing Notes behavior untouched
- `apps/console/src/components/modules/registry.tsx` — **zero changes required** (Vault slot exports keep their names)

Explicitly untouched (parallel-worktree exclusions): `App.tsx`,
`AppearanceSection.tsx`, `FileReferenceLink.tsx`, `panel/FilesTab.tsx`,
`fileIconThemes*`, `vscodeIconData.ts`, `fileIcons.ts`, `packages/plugin-sdk/**`,
`modules/Calendar*`, `lib/calendar*`, `TimeDateSection.tsx`, `packages/db/**`,
`packages/domain/src/calendar.ts`.

**File-open seam note (honest finding).** The brief assumed
`ctx.onOpenFileInPanel` already exists on `ModuleContext`; verification showed
it does not (it exists only on `RightPanelDeps`, wired inside the frozen
`App.tsx`, and the docked RightPanel hosting the Files tab only renders for the
chat module). Resolution, fully within this worktree's edit rights:

1. `ModuleContext` gains the optional field (additive; the shell can wire it
   later without touching the Vault module again).
2. Vault calls `ctx.onOpenFileInPanel?.(ref, { projectId })` first when present.
3. The always-working path: the Graph RAG inspector in the Sub Actions column
   embeds the **real `FilesTab` component** (reused, not edited) bound to the
   selected project and drives it with a local `FileOpenRequest` — the exact
   component the right-panel Files tab renders, so a clicked node opens in a
   Files tab surface with zero `App.tsx` edits.

## 3. Domain schemas (`packages/domain/src/project-graph.ts`)

```ts
ProjectGraphEdgeKindSchema = z.enum(["import", "markdown_link", "wikilink"]);

ProjectGraphNodeSchema = z.object({
  id: z.string(),            // == project-relative path (node identity)
  path: z.string(),
  name: z.string(),
  folder: z.string(),        // "" for root-level files
  ext: z.string(),           // lowercase, leading dot, "" if none
  kind: z.enum(["code", "markdown", "config", "asset", "other"]),
  sizeBytes: z.number(),
  clusterId: z.string(),     // "" when isolated/unclustered
  clusterLabel: z.string(),  // "" when unclustered
  degree: z.number(),
  inDegree: z.number(),
  outDegree: z.number(),
});

ProjectGraphEdgeSchema = z.object({
  source: z.string(),        // node id (path)
  target: z.string(),        // node id (path)
  kind: ProjectGraphEdgeKindSchema,
  weight: z.number(),        // distinct reference sites; >= 1
});

ProjectGraphClusterSchema = z.object({
  id: z.string(),            // "c0", "c1", … assigned by descending size, then label
  label: z.string(),         // dominant folder (deepest common ancestor), fallback node name
  nodeCount: z.number(),     // >= 2 (singletons are unclustered)
  dominantFolder: z.string(),
  hubNodeId: z.string(),     // highest-degree member, lexicographic tie-break
});

ProjectGraphSchema = z.object({
  projectId: z.string(),
  rootPath: z.string(),
  nodes: z.array(ProjectGraphNodeSchema),      // sorted by id
  edges: z.array(ProjectGraphEdgeSchema),      // sorted by (source, target, kind)
  clusters: z.array(ProjectGraphClusterSchema),
  stats: z.object({
    totalFiles: z.number(),
    totalEdges: z.number(),
    isolatedFiles: z.number(),
    truncated: z.boolean(),
    scannedAt: z.number(),   // Date.now() at scan
  }),
  truncated: z.boolean(),
});

ProjectGraphContextSchema = z.object({       // N-hop ego graph (local-search seam)
  center: z.string(),
  hops: z.number(),
  neighbors: z.array(ProjectGraphNodeSchema),
  edges: z.array(ProjectGraphEdgeSchema),    // incident edges among center ∪ neighbors
  clusterPeers: z.array(ProjectGraphNodeSchema), // same-cluster, not already in center ∪ neighbors
});
```

Node `kind` classification (data-driven from extension, table in code):
`code` = ts/tsx/js/jsx/mjs/cjs/py/rs/go/java/…; `markdown` = md/mdx/markdown;
`config` = json/yaml/yml/toml/ini/env/lock + known dotfiles; `asset` =
images/media/fonts; everything else `other`.

## 4. Server: walker guards, extractors, clustering, cache, API

### 4.1 Strict root-containment walker

- Skip directory names (exact): `node_modules`, `.git`, `dist`, `release`,
  `build`, `.next`, `.turbo`, `coverage`.
- Symlinks: an entry whose `realpath` escapes the project root is **skipped
  entirely** (never followed, never listed); a symlink resolving inside the
  root is skipped too (no duplicate traversal) — walker never leaves the root.
- File limits: skip > 512 KB and binary-sniffed files (first 8 KB contains a
  NUL byte, or extension in the binary denylist — images/media/archives/fonts).
- Cap: `maxFiles` default 600, clamped to [50, 1500]; when the cap is hit the
  walk stops and `truncated: true` is reported (statistically honest — never
  silently partial).
- Deterministic order: directory entries sorted lexicographically per
  directory; final node list sorted by path.

### 4.2 Edge extractors (zero fabricated edges)

All extractors resolve candidates against the **real scanned file set** only;
unresolved references produce nothing.

- **JS/TS** (`ts,tsx,js,jsx,mjs,cjs`): line-based regexes for
  `import … from "x"`, `export … from "x"`, `import("x")`, `require("x")`
  (single/double quotes; only static string literals). Resolution of a
  relative or root-aliased specifier: exact file → specifier + extensions in
  order `.ts .tsx .js .jsx .mjs .cjs .json .css` → `specifier/index` +
  extensions → ESM `.js`-to-`.ts`/`.tsx` mapping (`.js` tries `.ts` then
  `.tsx`). Bare package specifiers are never edges. `@/x` resolves to
  `src/x` + same extension chain (common Noodlecup convention), documented.
- **Python** (`py`): `from .mod import …` / `from .mod.sub import …` (leading
  dots → parent directories of the source file), `from pkg.mod import …` /
  `import pkg.mod` (project-root-relative module path), resolved with the same
  extension chain (+ `__init__.py` package match).
- **Markdown** (`md,mdx`): fenced-code-aware scanning; `![alt](src)` and
  `[label](href)` where href is a relative path ending in a known text
  extension (`.md .mdx .markdown .txt .ts .tsx .js …`) with optional
  `#anchor` (stripped); `./` and `../` normalized and contained.
- **Wikilinks**: `[[target#heading|alias]]` outside fences; resolution mirrors
  `vaultLinks.ts`: exact extensionless path match first, then basename match.

All edges are deduped by `(source, target, kind)` with `weight` = distinct
reference sites; self-edges dropped. Both endpoints must exist in the node set
by construction.

### 4.3 Community detection (pure, deterministic)

Weighted label propagation over non-isolated nodes only:

1. Init label(i) = i, nodes swept in sorted-id order (deterministic).
2. Each sweep: node adopts the neighbor community with the **max total edge
   weight**; ties broken by smallest label string; isolated nodes never vote.
3. Fixed cap: 30 sweeps or until stable (no label changes).
4. Communities with ≥ 2 members become clusters; the rest revert to
   unclustered (`clusterId: ""`).
5. Cluster ids assigned by descending nodeCount then label (stable): `c0…cn`.
   Label = dominant folder (deepest common ancestor folder of members; root
   members count as their first-level folder), fallback = hub file name.
   `hubNodeId` = max degree, lexicographic tie-break.

Swap point for future Leiden: `detectCommunities(nodes, edges) → Map<path, clusterId>`
is a pure function; nothing else knows the algorithm.

### 4.4 TTL cache

Module-level `Map<key, { graph, expiresAt }>` keyed by
`` `${projectId}:${maxFiles}` ``; TTL 60_000 ms; `?refresh=1` bypasses (and
overwrites). Cache is bounded (max 8 entries, oldest evicted) and never shares
entries across different `maxFiles`. No timers — entries are validated on read.

### 4.5 API contract (registered via one `registerProjectGraphRoutes(app, repos)` call)

- `GET /api/projects/:id/graph?maxFiles=600&refresh=0|1`
  - 404 `project not found` · 400 `invalid maxFiles` (non-numeric)
  - 200 `ProjectGraph`
- `GET /api/projects/:id/graph/context?path=<rel>&hops=1|2`
  - serves the **cached** graph for that project (`maxFiles` default); 404
    project / `graph not scanned yet` (when no cache exists) / `path not in graph`
  - path must be a node id (containment by construction); `hops` clamped to
    [1, 2] (documented default 1)
  - 200 `ProjectGraphContext`

### 4.6 Tests (`project-graph.test.ts`)

Synthetic temp project exercising: TS static/dynamic/require/re-export edges;
`.js` → `.ts`/`.tsx` resolution; `@/` alias; python relative + package imports;
markdown links (incl. `../` and anchors) + wikilinks (path, basename, alias,
heading); `node_modules`/`.git`/`dist` ignored; symlink escape rejected;
oversize/binary skipped; `maxFiles` truncation flag; clamping bounds; cluster
determinism (two runs identical) + expected cluster membership for a
two-cluster fixture; hub selection; N-hop context (1-hop exact, 2-hop transitive,
cluster peers, unknown path 404-ish null); cache hit/refresh semantics.

## 5. Console domain types & API

- `apps/console/src/api.ts` (additive only):
  `projectGraph(id, opts?: { maxFiles?: number; refresh?: boolean })` and
  `projectGraphContext(id, path, hops)` → `req<ProjectGraph | null>` /
  `req<ProjectGraphContext | null>` (optionalReq-style: 404 → `null`).
- Types come from `@noodlecup/domain` re-exports.

## 6. Pure helpers (`apps/console/src/lib/vaultGraph.ts`)

- `computeClusterLayout(nodes, edges, opts?: { width?, height?, padding?,
  iterations? }) → Map<id, {x, y}>`
  - Deterministic seed: per-node hash of its path (FNV-1a) → initial angle +
    radius inside its cluster's wedge around the canvas center (clusters at
    evenly spaced wedges, ordered by cluster id; unclustered nodes in a thin
    outer ring). Zero `Math.random`.
  - Bounded simulation (default 150 ticks, early-stop when total kinetic
    energy < ε): Coulomb repulsion with uniform spatial grid (cell size =
    repulsion radius → O(n·k) not O(n²)), Hooke springs on edges toward
    target length `L = clamp(base - 4·min(degree), 60, 160)`, weak cluster
    cohesion toward the live cluster centroid, weak center gravity, velocity
    damping 0.85, per-tick displacement clamp.
  - Output strictly inside `[padding, width−padding] × [padding,
    height−padding]` (final clamp). Fast for 200–600 nodes (< ~50 ms typical).
- `filterProjectGraph(graph, opts: { query?, kinds?, clusterId?, hideIsolated? })`
  → `{ nodes, edges, removedCount }` preserving the original node objects
  (search matches name or path, case-insensitive substring).
- `buildNeighborhood(graph, nodeId, hops) → { nodeIds: Set<string>, edgeIndices: number[] }`
  (BFS over adjacency; unknown node → empty sets; hops clamped ≥ 1).
- `CLUSTER_COLOR_VARS: readonly string[]` — 6 entries cycling only existing
  theme tokens: `--chart-primary`, `--chart-success`, `--chart-warning`,
  `--chart-destructive`, `--chart-file-accent`, `--chart-primary-dim` (verified
  present in `theme.css` for all four themes; graphs stay vibrant under
  `mono-dark`/`mono-light` by design).
- `clusterColorVar(clusterIndex | undefined)` → var name or `--chart-muted`.

## 7. 4-column Vault UX

### 7.1 Nav Column (`VaultNavSlot`)

- Top: mode switcher — segmented `Projects | Notes` (buttons, `aria-pressed`,
  same pattern as the workspace view-mode switcher).
- **Projects mode**: search input (filters name + path), list of all
  `ctx.projects` rows (name, compact monospace root path, honest `N files · M
  links` once that project's graph has been fetched this session; `…` while
  loading). Selected row uses `--surface-selected`. Empty states: "No projects
  yet", "No projects match". Counts come from a session-level
  `Record<projectId, ProjectGraph>` in the provider (fetched lazily per
  selected/visible project with the default cap, shared with the workspace —
  one fetch, two consumers).
- **Notes mode**: the existing nav body byte-for-byte (source select, project
  select for project-docs, search, tree, New Note, badges).
- Footer: Projects mode → selected project name + scan timestamp; Notes mode →
  existing file count/size line.

### 7.2 Workspace Column

- **Projects mode**: `VaultClusterGraph` (see 7.4) fills the workspace.
  Header (`VaultWorkspaceHeaderSlot`): `Vault` title + project name + node/edge
  counts + `truncated` badge (warning) + Refresh button. All editing actions
  hidden in this mode.
- **Notes mode**: existing workspace header + editor/preview/split unchanged.

### 7.3 Sub Actions Column

- **Projects mode**: `VaultGraphInspector` —
  - when a node is selected: cluster pill (color dot from the cluster var +
    label), degree/DIR stats, Incoming links list, Outgoing links list
    (entries clickable → select that node), N-hop context peers (from the
    `/graph/context` endpoint, fetched 1-hop on select with a 2-hop toggle —
    ego-graph "local search"), and the **`Open in Files panel` button**
    (`ctx.onOpenFileInPanel?.(ref, { projectId })` when the seam exists).
    Below: the real `FilesTab` (reused component) bound to the selected
    project, driven by a local `FileOpenRequest` so the clicked file is
    displayed read-only immediately — the always-working Files tab path.
  - when no node is selected: calm explainer ("Click a file node…") + graph
    stats summary.
  - Header slot text switches to `Graph Inspector` in Projects mode,
    `File Inspector` in Notes mode.
- **Notes mode**: existing File Inspector unchanged.

### 7.4 Cluster Map interaction contract (`VaultClusterGraph.tsx`)

- HTML5 `<canvas>` 2D, DPR-aware; **colors resolved at draw/theme-change time
  via `getComputedStyle(document.documentElement).getPropertyValue(…)`** — zero
  hardcoded color literals in code (audit-enforced). Re-resolve on a
  `MutationObserver` over `document.documentElement` `class` changes (theme
  switch) + ResizeObserver-driven resize.
- Layout via `computeClusterLayout`, recomputed when the graph identity
  changes (not on every pan/zoom); node radius 3 + `2.5·√degree` (clamped ≤
  14).
- Pan: background pointer-drag; Zoom: wheel anchored at cursor (0.4×–3×);
  Node drag: pointer-down on node moves it (layout position override,
  neighbors relax naturally since positions are frozen post-layout);
  hover: neighborhood highlight via `buildNeighborhood` + dim others; click
  (no drag movement): select node → inspector + open-in-Files behavior.
- Search field (workspace header row) highlights matches with a ring in
  `--ring` color.
- Edge-kind toggles (`Imports`, `Markdown`, `Wikilinks`), `Hide isolated`
  toggle, `Fit view` (reset transform to bounding box), `Refresh`
  (`refresh=1`), cluster labels drawn near centroids with a soft hull (alpha
  stroke around member positions); directional arrowheads on edges.
- Loading / error (with Retry) / empty states: no projects → nav-level empty;
  empty repo (0 files) → calm explainer; truncated scan → honest notice with
  the cap value and a hint to raise `maxFiles`.

## 8. Future SQLite persistence (phase 2, zero SQL shipped now)

Schema recorded in research §2.5 (graph_nodes / graph_edges /
graph_communities / graph_nodes_fts + sqlite-vec in phase 3). When built, it
lives entirely in `packages/db/` (`schema.ts` + idempotent
`MIGRATION_00N_SQL` in `migrations.ts`); the runtime module keeps pure
functions and gains a repository-backed loader behind the same
`ProjectGraphSchema` contract, so the console and MCP tool never notice the
storage swap.

## 9. Verification gates (all must pass before commit)

1. `pnpm -r build` — clean.
2. `pnpm -r typecheck` — clean.
3. `pnpm vitest run` — full suite green; report exact file/test counts;
   new test files: `project-graph.test.ts`, `vaultGraph.test.ts`.
4. Static audits over created/modified files:
   - zero hardcoded hex/rgb/hsl colors (only CSS var references in TS/TSX);
   - zero native `<select>`, zero `window.confirm`;
   - zero SQL outside `packages/db/`;
   - `git status -s` empty after commit; no edits to exclusion-listed files
     (`git diff --name-only` check);
   - no image/screenshot artifacts produced (text-only task).
5. Honest-report note: no visual/interactive inspection performed (canvas
   behavior verified by unit tests + build/typecheck only).
