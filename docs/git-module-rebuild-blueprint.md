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
