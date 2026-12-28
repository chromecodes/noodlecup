# Git Module Rebuild Blueprint — 4-Column Workspace, Git-Only Nav, Graph/Branches/Worktrees

Status: in progress (worktree `t3/rebuild-git-module-git-only-nav-graph`)
Text-only task: verified via build, typecheck, tests, and static grep audits — no screenshots.

## 1. Goal

Rebuild the `git` rail module as a standard 4-column slot module (same pattern as
`settings` / `notes` / `vault`): a **Git-only Projects Nav Panel** and a rich
**Workpanel** with three views — **Graph** (default), **Branches**, **Worktrees** —
driven end-to-end by real `git` CLI output (Rule 8: zero fabricated data).

## 2. Domain (`packages/domain/src/schemas.ts`)

Added after `ProjectGitDiffSchema` (git schemas stay grouped; `GitStatusSchema` and
`ProjectGitBranchesSchema` untouched — 100% backwards compatible):

- `GitRefSchema` → `GitRef`: `{ kind: "head" | "branch" | "remote" | "tag"; name: string }`
- `GitCommitNodeSchema` → `GitCommitNode`: `{ hash, shortHash, parents[], author, authorDate, subject, refs: GitRef[] }`
- `GitWorktreeInfoSchema` → `GitWorktreeInfo`: `{ path, head|null, branch|null, detached, bare, locked, lockReason|null, prunable, isMain }`
- `ProjectGitGraphSchema` → `ProjectGitGraph`: `{ isGitRepo, currentBranch|null, detachedHead, commits[], branches[], worktrees[], truncated }`

## 3. Server (`apps/server/src/runtime/git-info.ts`, `apps/server/src/app.ts`)

Pure parsers (no I/O) + thin runners reusing the existing `runGit`
(`spawn("git", args, { cwd })` — no shell, no `--force`, no `reset --hard`):

- `parseGitWorktrees(porcelain)` — `git worktree list --porcelain` records
  (`worktree`, `HEAD`, `branch refs/heads/…`, `detached`, `bare`, `locked [reason]`,
  `prunable [reason]`); first record gets `isMain: true`.
- `listGitWorktrees(rootPath)` — runs the porcelain command, returns `GitWorktreeInfo[]`.
- `parseGitRefs(raw)` — parses `%D` decorations: `HEAD -> main` (head + branch),
  `origin/main` (remote), `tag: v1.0.0` (tag), plain local branches; ignores bare
  `HEAD` and `origin/HEAD`.
- `parseGitLog(raw)` — `%H\x1f%h\x1f%P\x1f%an\x1f%aI\x1f%s\x1f%D` records separated by
  `\x1e`, so subjects containing `|`, quotes, or unicode never break parsing.
- `getProjectGitGraph(rootPath, { limit, branch })` — clamps `limit` to 10–200
  (default 80), `git log --topo-order --max-count=<limit+1> …` with `--all` or a
  `validateBranchName`-checked `refs/heads/<branch>` filter; detects
  `truncated = commits.length > limit` and slices. Returns
  `{ ok: true, graph } | { ok: false, error }` (invalid branch → clean error).
  Non-git paths → honest `{ isGitRepo: false, … }` with `ok: true`.

Route `GET /api/projects/:id/git/graph?limit=&branch=` in `app.ts`: 404 unknown
project, 400 non-integer limit or invalid branch, honest non-git payload otherwise.

Tests in `git-info.test.ts`: parser units + `getProjectGitGraph` against a real temp
repo (branch, merge commit, tag, annotated tag, linked `git worktree add`, dirty
tree, detached HEAD, truncation, invalid branch).

## 4. Console API + pure helpers

- `api.projectGitGraph(projectId, { limit?, branch? })` in `apps/console/src/api.ts`.
- `apps/console/src/lib/gitGraph.ts` (pure, React-free) + colocated `gitGraph.test.ts`:
  - `partitionGitProjects(projects, statuses)` → `{ gitProjects, nonGitProjects, unknownProjects }`
  - `filterGitProjects(projects, statuses, query)` — strictly `isGitRepo === true`,
    query matches name / rootPath / branch.
  - `GRAPH_LANE_COLOR_VARS` — concrete `--chart-*` CSS token vars (verified present in
    all four themes in `theme.css`: `:root`, `.dark`, `.light.theme-mono`,
    `.dark.theme-mono`): `--chart-primary`, `--chart-success`, `--chart-warning`,
    `--chart-destructive`, `--chart-file-accent`. Zero hex.
  - `assignGitGraphLanes(commits)` — deterministic single-pass topological lane layout:
    lane tips keyed by expected parent hash; first parent continues the commit's lane;
    second+ parents draw merge curves; parents already tracked elsewhere draw
    fork curves; free lanes are reused before new ones open; orphans and empty input
    are safe; no loops. Each row: `{ commit, lane, colorVar, segments, activeLanesBefore, activeLanesAfter, maxLanes }`
    with segments `{ kind: "pass" | "fork" | "merge", lane, fromLane }`.
  - `formatRelativeTime(isoDate, nowMs?)` — git-author ISO dates → `just now`/`5m`/`3h`/`2d`/date.
  - `groupWorktreesByBranch(worktrees)` → `Map<string | null, GitWorktreeInfo[]>`.
  - `matchWorktreeProject(worktree, projects)` → registered `ProjectRecord | null` by path.
  - `filterCommits(commits, query)` — shortHash/hash/subject/author/ref names.

## 5. Console 4-column UI

- `components/modules/GitModule.tsx` — `GitModuleProvider` (shared `projects`,
  `statuses`, `loadingStatuses`, `refreshStatuses`, `selectedProjectId`, active tab;
  ctx sealed via `GitModuleCtx = Pick<ModuleContext, …>`), `GitNavHeaderSlot` (null),
  `GitNavSlot` (Git-only list + search + refresh + per-repo branch pill, clean vs
  `N changed`, worktree badge, ahead/behind, `--surface-selected` highlight, honest
  empty state, muted `N non-git folders excluded` footer, auto-select first repo),
  `GitWorkspaceHeaderSlot` (`Git · <repo>` + branch/clean summary left; Refresh +
  Start thread here right), `GitWorkspaceSlot` (3 segmented tabs).
- `components/modules/git/GitGraphPanel.tsx` — toolbar (branch `Select` from
  `ui/select.tsx` "All branches" + real branches, search, Show more when truncated);
  dashed "Working tree · N uncommitted changes" entry above HEAD when dirty; per-row
  SVG rails/curves using `GRAPH_LANE_COLOR_VARS`; ref pills (HEAD/branch/remote/tag)
  + worktree pin; monospace shortHash, subject, author, relative date; click → inline
  commit detail (full SHA + `CopyButton`, parents, refs, author, ISO date, subject).
- `git/GitBranchesPanel.tsx` — real local branches, current highlighted, worktree
  badge, one-click Checkout (`api.checkoutProjectBranch`, honest error on dirty
  tree), inline Create Branch (`api.createProjectBranch`).
- `git/GitWorktreesPanel.tsx` — main checkout visually connected to linked worktrees
  (`listGitWorktrees` data): branch/detached HEAD, short SHA, `compactPath`,
  locked/prunable/bare badges, project badge + Start thread here on path match.
- `modules/registry.tsx` — `id: "git"` converts to the slot pattern
  (`wrapSlots`/`renderNav`/`navHeader`/`workspaceHeader`/`renderWorkspace`/`render`),
  `hasThreadSidebar: false`; `getBadge` unchanged.
- `GitView.tsx` stays exported as a thin compatibility wrapper (builds a
  `GitModuleCtx`-shaped ctx from its old props, renders provider + workspace) —
  zero external importers break (registry was the only one; grep-verified).

## 6. Reuse / constraints checklist

- Reuse: `ui/select.tsx`, `ui/input.tsx`, `ui/button.tsx`, `Badge`, `Dialog` (no
  `window.confirm`), `CopyButton`, `GitBranchSelector` (nav stays lean; selector not
  needed in rebuilt workspace), `compactPath`, `cn`, `runGit`, `validateBranchName`.
- Zero SQL (no DB changes). Zero hardcoded hex/rgb/hsl in `.ts`/`.tsx` — OKLCH CSS
  tokens only; graph lanes use theme-isolated `--chart-*` (vibrant in all 4 themes).
- No overlap with the parallel icon-themes work (none of the excluded files touched).
- Git safety: argument-array `spawn` only, via existing `runGit`.

## 7. Verification

`pnpm -r build` · `pnpm -r typecheck` · `pnpm vitest run` (report counts) ·
static grep audits (hex colors, native `<select`, `window.confirm`, SQL, excluded
files) · clean commit on the worktree branch.

## Addendum §2 — Git Graph+ redesign (2026-12-28)

Visual grammar inspired by Git Graph+ (design only, all code written fresh; zero copied code):

- **Per-lane colors (bug fix):** `GitGraphSegment` carries its own `colorVar` (its landing lane's
  `--chart-*` token); `GitGraphPanel` paints each segment with `segment.colorVar`, never the row color.
- **Tabular graph:** fixed 28px rows, `Graph | Description | Date | Author | Commit` headers, zebra/hover,
  `--surface-selected` active row. Rounded (Bezier) / Angular (45° chamfer) toggle persisted in
  `localStorage`. Hollow ringed dots for merges/HEAD; dashed hollow uncommitted row pinned on top when dirty.
- **Ref pills before subject:** HEAD (filled `--primary`), local (lane-dot tint, pin icon), remote (outline),
  tag, worktree pin; branch pills open a quick `Menu` (Checkout, Pin/Unpin, Filter to branch, Copy name).
- **Toolbar:** branch `Select`, live search with match count, style toggle, Simplify toggle
  (`simplifyGitGraphRows` collapses straight pass-throughs, preserves HEAD/refs/merges/forks/roots,
  honest `Simplified: N of M commits` hint), pinned branches per project
  (`noodlecup:git-pinned-branches:<projectId>`) floated first in Branches + leftmost-lane priority in
  `assignGitGraphLanes(commits, pinnedBranches?)`.
- **Infinite scroll:** near-bottom of the graph fetches `limit + 80` (server clamp raised to 500) with a
  quiet spinner; no manual Load-more button.
- **Commit detail drawer:** bottom split pane (`GitCommitDetailPane`, `max-h-[42%]`, Escape/X to close) fed by
  `GET /api/projects/:id/git/commits/:hash` → `getCommitDetail(rootPath, hash)` (strict hex SHA validation,
  `git show` numstat/name-status + bounded patch via `GIT_DIFF_MAX_PATCH_BYTES`). Parent chips select + scroll
  to the parent row. Files support List|Tree (`buildFileTree`) with honest `+a/-d` (null → `—`).
- Domain: additive `GitCommitFileChangeSchema` + `GitCommitDetailSchema` only. Zero hex, zero native
  `<select>`, zero SQL, `runGit()` spawn only.

## Addendum §3 — Branch legends, lineage highlight, worktrees & PRs (2026-12-28)

At-a-glance clarity pass (all data real, all code fresh; baselines §1–§2 + Addendum §2 unchanged):

- **Domain (additive, backwards-compatible):** `GitBranchComparisonSchema` `{branch, baseBranch, ahead, behind}`
  + optional `baseBranch` / `branchComparisons` on `ProjectGitGraphSchema`; `GitPullRequestSchema` +
  `ProjectGitPrsSchema` `{available, reason, defaultBranch, prs}`. No DB/SQL changes.
- **Server (`git-info.ts`, `app.ts`):** real base-branch detection (`origin/HEAD` symbolic ref → existing
  `main` → `master` → current branch, verified refs only); honest per-branch `ahead`/`behind` vs base via
  `rev-list --left-right --count <base>...<branch>` capped at 40 branches, included on `getProjectGitGraph()`.
  Read-only `listProjectPullRequests()` via `spawn("gh", ["pr","list","--state","all","--limit","40","--json",…],{cwd})`
  (5s timeout, `https:`-only URLs, honest `{available:false, reason}` on missing/unauthenticated/non-GitHub —
  never fabricated PRs), 60s in-memory cache (`?refresh=1` bypass), route `GET /api/projects/:id/git/prs`.
  Reuses the `pr-watcher.ts` gh-runner convention (exported `runGhDefault`, arg-array spawn, no shell).
- **Console helpers (`lib/gitGraph.ts`, pure + tested):** `formatAheadBehind`, `traceBranchLineage` /
  `traceCommitLineage` (reachable lineage from a branch tip back to the fork/base spine + merge-back commit,
  cycle-safe bounded walk returning commit/edge sets), `mergeFlowLabel` (real parents/refs only),
  `buildWorktreeOverlay` (worktree → lane color/SHA/locked/prunable), `orderBranchLegendBranches`.
- **Graph panel:** compact Branch & Worktree Color Legend under the toolbar (lane-color dot, HEAD/pin,
  `↑N ↓M` vs base, worktree + PR badges; click toggles lineage focus, hover previews, merge-row hover traces
  the merged source), symbol key (solid=commit, double-ring=merge, ringed=HEAD, dashed=uncommitted),
  `LANE_WIDTH=22`, double-ring merge nodes + `Merge` badge + clickable `PR #N merged` badge on real merge
  commits, `wt: <basename>` pills on worktree commits, worktree strip (collapsible >4, click focuses).
  Focused lineage illuminates (opacity 1, strokeWidth 2.5); unrelated rows/rails dim to 0.25.
- **Panels:** `GitBranchesPanel` + `GitWorktreesPanel` reuse the same lane dots, `↑N ↓M vs <base>`, PR badges
  and worktree indicators; new `GitPrsPanel` (4th `PRs` tab with honest open-count) — state filter pills,
  `head → base` flow with lane dots, OPEN/MERGED/CLOSED/DRAFT token badges, author/relative time,
  Focus-in-graph (graph tab + lineage/hash focus) and safe `https:` external open (desktop bridge →
  `window.open` fallback); honest unavailable empty state.
- **Constraints:** zero hex/rgb/hsl (OKLCH + `--chart-*` only), zero native `<select>`, zero
  `window.confirm`, zero SQL, `spawn("git"|"gh", args, {cwd})` only, no held-branch/unrelated-file edits.

## Addendum §4 — Separate-branch lanes: global `maxLanes`, dedicated lanes & 12-color palette (2026-12-28)

User report (base `dfa5a0e` on `main`): "the git graph of branch has not changed at all, i want
to each branch separately." Live repo inspected read-only (`git log --topo-order --all
--max-count=120`, `git branch`): **47 local branches**, dense merge/fork history (many
checkpoint commits plus real merges) — small repos (3–5 branches) and dense repos (30+) must
both render cleanly. Reference visualization supplied by the user mid-task: a continuous
spine with ringed merge nodes, each side branch drawn as its own colored bracket segment
with crisp fork-out/merge-in curves — the aesthetic this addendum targets (dedicated lane +
persistent per-branch color per branch; in `separate` mode columns advance per branch by
design, while the reference stacks short sequential brackets tightly — `compact` mode is
the tight-stacking alternative).

### Root causes verified in code

1. **Running `maxLanes` per row** (`lib/gitGraph.ts`): `assignGitGraphLanes` wrote the
   in-loop running maximum into each row, contradicting its JSDoc. `rows[0].maxLanes` is
   usually `1`, so `GitGraphPanel` sized the sticky Graph header / `UncommittedCell` at
   32px while later rows were wider — jagged `Description` column, misaligned rails.
2. **Aggressive lane packing**: freed lanes were instantly recycled via `tips.indexOf(null)`,
   stacking unrelated branches on one column so they read as fused.
3. **5-color collision**: `GRAPH_LANE_COLOR_VARS` cycled only 5 `--chart-*` tokens
   (`lane % 5`); lanes 0 and 4 were even the *same* color in light themes
   (`--chart-file-accent` ≡ `--chart-primary`). With 10–35 concurrent branches colors
   constantly collide.
4. **Broken curve focus**: `LaneCell.segStyle` guessed lineage from `segment.lane ===
   row.lane`, dimming/lit curves by lane number instead of true parent-edge membership.

### Design

- **Global `maxLanes` (second pass):** after the single layout pass, every returned row is
  rewritten with the final global maximum lane count. One uniform `graphColWidth =
  LANE_PAD + maxLanes * LANE_WIDTH` sizes the sticky header, `UncommittedCell`, and every
  `LaneCell` SVG — zero jagged shift.
- **Layout modes** (`GitGraphLaneMode = "separate" | "compact"`, persisted via
  `readGitGraphLaneMode`/`writeGitGraphLaneMode`, key `noodlecup:git-graph-lane-mode`,
  default `"separate"`; `assignGitGraphLanes(commits, pinned?, opts?)` trailing-opts,
  backwards compatible):
  - `separate` (default): every distinct branch/lineage gets its **own dedicated lane
    column, never reused** for an unrelated branch. Continuation along the same lineage
    (inbound tip → first parent, or a curve into an already-tracked lane) keeps that
    lane; any *fresh* allocation (new branch tip, untracked merge parent, orphan) appends
    a brand-new lane. Dead lanes stay blank columns, so each branch reads as its own
    continuous vertical line with crisp fork-out / merge-in curves.
  - `compact`: classic slot-reusing packing (previous behavior) for narrow graphs.
  - **Priority lanes:** `currentBranch` → `baseBranch` → `pinnedBranches` (in that order)
    reserve the leftmost lanes; non-priority fresh tips skip unclaimed reserved lanes
    (compact) or append beyond them (separate). A priority branch that arrives as a fresh
    tip (or as an untracked merge parent) claims its reserved lane.
- **Segment metadata:** every `GitGraphSegment` gains `fromHash` (child commit at the top
  of the drawn edge) and `targetHash` (parent/next commit the edge lands on), plus
  `branchName` where derivable from the target commit's refs. `LaneCell` highlights via
  the proven helpers: curves are lit iff `${fromHash}->${targetHash}` ∈
  `lineage.edgeKeys`; pass/in rails iff `targetHash` ∈ `lineage.commitHashes`;
  unrelated segments dim to 0.25. `laneBranchLabels(rows)` / `branchNameForLane(rows,
  lane)` map lane index → owning branch for SVG `<title>` tooltips + `data-branch`.
- **Palette:** `GRAPH_LANE_COLOR_VARS` expands to **12 tokens** `--chart-branch-1..12`,
  declared with concrete OKLCH literals in **all four** theme blocks of `theme.css`
  (`:root`/`.light`, `.dark`, `.light.theme-mono`, `.dark.theme-mono`; mono blocks copy
  their base theme exactly as the existing `--chart-*` palette does, so graphs stay
  vibrant under mono). Hues are interleaved around the wheel (blue 263°, amber 58°,
  green 149°, red 27°, purple 295°, teal 185°, pink 330°, lime 115°, sky 210°, gold 80°,
  magenta 300°, emerald 165°) so *adjacent* lanes never share a similar hue; light
  L≈0.55–0.72, dark L≈0.70–0.82. `branchColorVar(i)` (alias of `laneColorVar(i)`) cycles
  the 12. Zero hex/rgb/hsl. `branchLaneColors(rows)` keeps mapping each branch ref to its
  own lane's color, so Graph legend, Branches, Worktrees (and PRs) dots match exactly;
  all panels call `assignGitGraphLanes` with the same persisted mode + priority opts.
- **Wide-graph scroll strategy:** the graph body becomes one `overflow-auto` region (both
  axes) whose inner content has `min-width = graphColWidth + 180px (min Description) +
  92px (Date) + 150px (Author) + 84px (Commit)`. Date/Author/Commit keep fixed widths and
  Description keeps ≥180px — they are reached by horizontal scroll, never crushed.
  Worked example, `maxLanes = 35`: `graphColWidth = 10 + 35×22 = 780px`; inner min-width
  `780 + 180 + 326 = 1286px` → a bounded horizontal scrollbar appears in the panel while
  every text column stays fully legible. Small graphs (`maxLanes ≤ ~8`) fit without
  scrolling at typical panel widths.
- **UI:** `Separate | Compact` segmented toggle beside `Rounded | Angular` in the graph
  toolbar (persisted, default Separate, recomputes lanes immediately); per-lane SVG
  `<title>`/`data-branch` tooltips; Branches panel gains one-click **Focus** (graph tab +
  lineage focus, clears the server branch filter) alongside Filter; Worktrees/PRs panels
  reuse the focused lane colors and their existing focus affordances.

### Verification plan

Unit tests (`gitGraph.test.ts`): global `maxLanes` identical on every row incl. `rows[0]`;
separate mode gives 2/5/10 branches distinct non-reused lanes **and** colors even when
earlier branches merge/end before later ones start; compact still reuses freed lanes;
current/base/pinned occupy leftmost lanes; `branchLaneColors`/`buildWorktreeOverlay`
consistency; segment lineage highlighting matches true connected edges; mode persistence
defaults to `separate`. Then `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run`
(report counts), static grep audits (hex/rgb/hsl in touched files, `<select`,
`window.confirm`, SQL, `--force`, `reset --hard`), clean commit on the worktree branch.
Visual/screenshot check: none planned (text-only task, consistent with §1) unless stated
otherwise in the final report.

## Addendum §5 — Reference-matched brackets: side-branch curve color, monotonic colors, tight hugging (2026-12-28)

User report (base on `main`, reference screenshot = Noodlecup's own history):
"i haven't seen any visual changes in the git graph" — the Addendum §4 graph rendered
but did not match the reference: fork-in curves were painted in the parent spine's blue,
reused lanes repeated colors (`lane % N`), lanes were wide (`LANE_WIDTH=22`), and every
row reserved the global width, leaving a barren staircase beside lane 0. This addendum
matches the reference pixel grammar exactly (all data still real, all code fresh).

### Reference grammar (top→bottom in the screenshot)

- Lane-0 spine stays blue (`--chart-branch-1`): straight rail, solid dots, and hollow
  double-ring merge nodes (outer ring `r=5` filled `--background` stroked spine color
  `strokeWidth=2`, inner solid dot `r=2`).
- Each side branch is one closed colored bracket in its **own** color: the top
  merge-out curve exits horizontally from the blue merge ring to the side lane, the
  vertical rail + solid dot(s) carry that color, and the bottom fork-in curve carries
  that same color back into the blue parent dot. Brackets read top→bottom
  yellow → pink → orange → teal → purple → yellow … with **zero adjacent repeats**.
- Concurrent branches occupy adjacent lanes in distinct colors while active; a closed
  lane column is immediately reusable by the next bracket.
- Commit text hugs the rails: rows with only lane 0 active start text beside lane 0;
  only rows with active side lanes indent. `HEAD` subject is bold.

### Root causes verified in code (`lib/gitGraph.ts`, pre-§5)

1. **Fork-in painted blue:** the `existing >= 0` curve branch used
   `laneColorVar(existing)` for both `fork` and `merge`. For a fork-in
   (`parentIdx === 0`, parent tracked on lane 0) `existing` is the spine lane, so the
   bottom half of every bracket rendered blue instead of the side branch's color.
2. **Color tied to lane index:** every segment/row used `laneColorVar(lane)`, so in
   `compact` mode a recycled lane repeated the same color for unrelated branches.
3. **Uniform row width:** `LaneCell` always sized `LANE_PAD + maxLanes * LANE_WIDTH`
   (global max), so text never hugged lane 0 and dead separate-mode columns wasted
   horizontal space on every row.
4. **Bloat geometry:** `LANE_WIDTH=22`, `strokeWidth=1.5`, merge nodes were a triple
   ring (`r=6.5` + `r=4` + `r=1.4`), dots had no halo, and rounded curves were a loose
   S departing the merge ring vertically along the spine.

### Design (pure helpers in `lib/gitGraph.ts`, rendering in `GitGraphPanel.tsx`)

- **Monotonic per-branch colors:** lane state gains a parallel `laneColorIndex[lane]`
  (color index of the lineage currently occupying the lane) plus a
  `nextColorIndex` counter starting at `reservedCount`. Every fresh allocation
  (new branch tip, untracked merge parent, compact lane reuse) claims the next index;
  priority (current → base → pinned) branches claim their reserved lane index.
  Continuations (inbound tip → first parent, curves into a tracked lane) keep the
  occupying lineage's index. Colors are `laneColorVar(colorIndex)` over the existing
  12-token `--chart-branch-*` palette — zero hex, all four themes.
- **Curve coloring rule:** a `fork` segment is painted with the **committing**
  lineage's color (`fromLane`); a `merge` segment with the **target** side lineage's
  color (`lane` — fresh monotonic or the tracked lane's current index); `pass`/`in`
  rails with their lane's current lineage color; row dots with their lineage color.
  Only the lane-0 spine lineage stays `--chart-branch-1`. `branchLaneColors(rows)`
  keeps mapping each branch ref to its row dot color, so legend / Branches /
  Worktrees / PRs dots match brackets 1:1 (monotonic-aware, no `lane % N`).
- **`activeWidthLanes`:** new `GitGraphRow.activeWidthLanes` = max lane index actually
  drawn on that row (row lane + every segment lane) + 1, min 1. `row.maxLanes` stays
  the **true global** maximum stamped on every row (Addendum §4 invariant, unchanged).
- **Modes & persistence:** `GitGraphLaneMode` values unchanged (`"compact"` |
  `"separate"`); the persisted default flips to the reference bracket layout.
  Storage key bumps to `noodlecup:git-graph-lane-mode:v2` defaulting to `"compact"`
  (a stale `"separate"` under the old key is ignored, so existing users see brackets
  immediately); toolbar labels become **Brackets | Separate**. `assignGitGraphLanes`
  default mode becomes `"compact"` to match the UI default (explicit opts unchanged).
  `separate` keeps Addendum §4 dedicated never-reused columns, sized by global
  `maxLanes`; `compact` sizes each row by `activeWidthLanes`.
- **Geometry (`GitGraphPanel.tsx`):** `LANE_WIDTH=14`, `LANE_PAD=10`, `ROW_HEIGHT=28`
  (matches the `h-7` rows), base `strokeWidth=2` (lineage-lit `2.5`, dim `0.25`),
  `strokeLinecap/Linejoin="round"`. Regular dot `r=3.5` filled branch color with
  `var(--background)` halo `strokeWidth=1.5` (rail breaks cleanly); merge/HEAD node =
  outer ring `r=5` + inner dot `r=2` (no triple ring). Rounded paths: `merge` exits
  horizontally from the ring with a quarter-corner
  (`M x1 midY L x2−sign·r midY Q x2 midY x2 (midY+r) L x2 height`,
  `r=min(8,|dx|,height−midY)`); `fork` drops vertically from the branch dot through a
  smooth cubic S to a vertical arrival at `(x2, height)`. Both end vertical at
  `y=height`, aligning exactly with the next row's `y=0` rail at the same `x` — no
  gaps/kinks. Angular style unchanged in spirit (chamfered). Draw order: segments
  (`pass`/`in`/`fork`/`merge`, always `stroke={segment.colorVar}`) under dots/rings.
- **Per-row hugging:** `LaneCell` width = `LANE_PAD + activeWidthLanes·LANE_WIDTH` in
  `compact`, `LANE_PAD + maxLanes·LANE_WIDTH` in `separate`. The sticky header and
  `min-width` keep the global width so Date/Author/Commit stay flush-right while
  Description text starts right after that row's active rails. `HEAD` subject renders
  `font-semibold`. All §2–§4 features kept (legend, ↑/↓, Merge/PR badges, `wt:` pills,
  lineage focus, Simplify, search, detail drawer, PRs/Worktrees/Branches tabs).

### Verification plan

Unit tests (`gitGraph.test.ts` Addendum §5): both merge-out and fork-in curves carry
the side branch's own color (never spine blue); sequential non-overlapping branches
reusing one lane in `compact` get consecutive distinct monotonic colors
(yellow→pink→orange→teal… palette order) with matching merge/fork curves;
`maxLanes` identical globally while `activeWidthLanes` hugs per row;
`noodlecup:git-graph-lane-mode:v2` defaults to `"compact"` even with old-key
`"separate"` present; `branchLaneColors` exactly matches bracket colors.
Then `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run` (report counts),
static grep audits (hex/rgb/hsl, `<select`, `window.confirm`, SQL, `--force`,
`reset --hard`), clean commit on the worktree branch. Visual check: static
geometry audit against the §5 reference grammar (no screenshot tooling claimed).

## Addendum §6 — VS Code MIT swimlane port + decluttered dense graph (2026-12-28)

Complete rework of the graph layout engine and panel density, cleanly porting
the algorithm and SVG path geometry of VS Code's Source Control History graph:
`microsoft/vscode` `src/vs/workbench/contrib/scm/browser/scmHistory.ts`, MIT
Licensed. Attribution: this addendum and `lib/scmSwimlanes.ts` port that MIT
algorithm's ideas and circular-arc geometry; no AGPL-3.0 code is used anywhere.
The supplied reference screenshot matches that file's geometry 1:1 (dense
11px lanes, 22px rows, circular arcs of radius 5, merge double-rings).

### Dense swimlane model (replaces sparse lane tips)

The old engine (`assignGitGraphLanes`, sparse `tips[lane] | null` with recycled
columns and a global row width) is superseded for rendering by a dense model:

- `inputSwimlanes[]` is the previous row's `outputSwimlanes[]` copied verbatim —
  **zero `null` holes**: every lane is a `{ id, colorVar }` node expecting a
  concrete parent hash.
- Building `outputSwimlanes` for a commit: iterate the input lanes. The lane
  whose `id` is this commit is consumed — replaced in place by its first parent
  (color: the commit's ref color else the consumed lane's color) — or simply
  dropped, so **every lane to its right shifts left by one column** on this row
  (the S-bend `shift` path). All other lanes pass through copied.
- Remaining parents (second+ parents, or the first parent when the commit is a
  fresh untracked tip) append, reusing an existing lane's color when that parent
  is already tracked, else the parent ref's color when known, else the next
  color in the 5-color rotation. Primary/current/HEAD refs anchor to the spine
  token `--scm-graph-ref`.
- `circleIndex` is where the commit's dot sits (its input lane, or the end of
  the input array for a fresh tip); `circleColorVar` resolves from the output
  lane at that index, else the input lane, else the spine token. Row width is
  per-row and hugging: `11 * (max(input, output, 1) + 1)`.

### Exact circular-arc geometry

Constants: `SWIMLANE_HEIGHT=22`, `SWIMLANE_WIDTH=11`,
`SWIMLANE_CURVE_RADIUS=5`, `CIRCLE_RADIUS=4`, `CIRCLE_STROKE_WIDTH=2`,
`strokeWidth=1` for all paths. Paths (W=11, H=22, R=5, midY=H/2):

- `pass`: straight vertical `M x 0 V H`.
- `shift` (lane compaction S-bend after a right lane closes):
  `M x 0 V 6 A R R 0 0 1 x-R H/2 H x'+R A R R 0 0 0 x' H/2+R V H`.
- `base` (fork-in closing into the parent dot, drawn on the parent row in the
  closing branch's own color): `M [W*(index+1)] 0 A W W 0 0 1 [W*index] H/2 H [W*(circleIndex+1)]`.
- `merge` (additional parent out of the merge dot, in the side branch's color):
  `M [W*parentOutputIndex] H/2 A W W 0 0 1 [W*(parentOutputIndex+1)] H M [W*parentOutputIndex] H/2 H [W*(circleIndex+1)]`;
  a reversed merge (`parentOutputIndex < circleIndex`) mirrors with sweep 0 so
  coordinates never go negative.
- `in` / `out`: vertical stubs from the row edges to the dot (`in` in the
  arriving lane's color, `out` only when the commit has parents).
- Circles drawn strictly after paths: HEAD = outer ring r5 (background fill,
  lane color stroke 2) + inner dot r2; merge = outer ring r5 + hollow inner
  ring r2.5 stroke 1.5; regular = filled dot r3.5 with background halo stroke
  1.25. Lineage focus (from `traceBranchLineage`/`traceCommitLineage`) raises
  member paths to strokeWidth 1.75/opacity 1 and dims the rest to 0.25, matched
  by exact `fromHash`/`targetHash` path membership — never by lane number.

### Theme tokens

Seven zero-hex OKLCH tokens — `--scm-graph-ref`, `--scm-graph-base`,
`--scm-graph-1` … `--scm-graph-5` — declared with identical literals in **all
four** theme blocks (`:root`/`.light`, `.dark`, `.light.theme-mono`,
`.dark.theme-mono`) of `apps/console/src/theme.css`, so mono themes keep the
vibrant graph. Values are the OKLCH conversions of the VS Code MIT palette
(spine blue, base orange, amber, magenta, burnt-orange, teal, purple); no hex
strings appear even in CSS comments, keeping strict hex-grep audits at zero.

### UI declutter plan (`GitGraphPanel.tsx` + new `GitGraphRowSvg.tsx`)

- **Single-line toolbar** (`h-9`): branch filter `Select` + compact search
  (`Filter commits…` with match count when active) left; `Simplify` toggle
  pill, `Branches (N)` drawer toggle, refresh, compact commit count right. The
  legacy `Brackets | Separate` and `Rounded | Angular` segmented controls are
  removed from the toolbar; the dense engine has one canonical layout.
- **Collapsible legend/worktrees drawer**: collapsed it is one slim summary
  bar (active focus pill when focused, current/base names, worktree count);
  expanded it shows the branch chips (graph-color dots, ahead/behind vs base,
  PR badges), worktree chips, and the symbol key. Default collapsed so row 1
  sits immediately under the toolbar.
- **Dense 22px rows, no zebra, no row borders**: `hover:bg-[var(--state-hover)]`,
  selected `bg-[var(--surface-selected)]`. Subject immediately follows the
  per-row hugging SVG rail (22/33/44px…). HEAD/top subject is `font-semibold`;
  merge subjects use `--muted-foreground`. Ref pills render **after** the
  subject in the description flex slot (`text-[10px]`, branch color dot, HEAD
  highlight, `wt:` chip, `PR #N merged` button) so text never leaves a gap by
  the rail. Right metadata is responsive and tabular: relative date (64px),
  author (`hidden lg:flex`, 120px), short hash (`font-mono text-[10px]`, 60px,
  copy-on-click).
- **Preserved intact**: uncommitted row pinned on top when dirty (22px, dashed
  ring + dashed connector into the HEAD lane, opens the working-diff drawer),
  on-scroll infinite loading (+80 up to 500), lineage hover/click illumination,
  `BranchPill` action menu (Checkout/Pin/Filter/Copy), and the bottom
  `GitCommitDetailPane` drawer. Pure `gitGraph.ts` helpers (partition/filter,
  relative time, simplify, pins, lineage tracing, worktree overlay, PR lookup,
  initials, basename) are reused untouched — zero duplication.
- **Panel color sync**: Branches, Worktrees, and PRs panels read branch colors
  from `branchColorsFromSwimlanes(buildScmSwimlanes(...))` so every dot matches
  the graph 1:1.

### Verification plan

New pure engine `lib/scmSwimlanes.ts` + `scmSwimlanes.test.ts`: dense
shift-left with exact `A 5 5` S-bends and zero holes; `base` arc on the parent
row in the side color reaching the parent dot x; `merge` arc on the merge row
from the dot curving to the bottom edge; color rotation 1→5 with spine/ref
anchored blue; exact per-row widths on a 3-lane overlapping stack; reversed
merge (`parentOutputIndex < circleIndex`) never emits negative coordinates;
root commits emit no `out` stub; `branchColorsFromSwimlanes` equals node
colors. Then `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run` (exact
counts), static grep audits (hex/rgb/hsl, `<select`, `window.confirm`, SQL,
`--force`, `reset --hard`), clean commit on the worktree branch. Visual check
honesty: geometry is asserted by exact-string unit tests against the §6
formulas; no live screenshot is claimed unless one is actually captured.
