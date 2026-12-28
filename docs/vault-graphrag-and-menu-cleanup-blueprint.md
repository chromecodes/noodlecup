# Thread Menu Cleanup, Vault Graph Ignores, Circular Clusters & GraphRAG Tool Blueprint

Status: **Implemented**

## 1. Scope (4 Focused Fixes)
1. **Trim `ThreadMenu.tsx`:** Remove **Snooze** and **Notification** sections from the sidebar thread context menu (keeping Pin, Mark read/unread, Settle, Cost, Export, Rename, Regenerate name, Archive, Delete). Existing server endpoints and Settings → Threads remain intact.
2. **Vault graph ignores (`apps/server/src/runtime/project-graph.ts`):**
   - Respect real `.gitignore` rules inside git repos using `spawnSync("git", ["-C", rootPath, "ls-files", "--cached", "--others", "--exclude-standard", "-z"])` (arg array, no shell interpolation; falls back to directory walk for non-git folders).
   - Skip Python virtualenvs/caches (`.venv`, `venv`, `env`, `virtualenv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`, `.nox`, `.eggs`, `site-packages`, `*.egg-info`, etc.) and package/lock files (`package.json`, `package-lock.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `composer.json`, `composer.lock`, `Cargo.lock`, `Gemfile.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `requirements*.txt`, `pyvenv.cfg`, `*.pyc`, `*.pyo`, `*.pyd`, `*.whl`, `.npmrc`, `.yarnrc*`).
3. **Circular Vault clusters (`apps/console/src/lib/vaultGraph.ts`):**
   - Replace square-box clamping (`[pad, width-pad] × [pad, height-pad]`) and flat wedge jitter with:
     - **Cluster centers** arranged around a ring (radius proportional to canvas min-dimension).
     - **Within-cluster nodes** seeded on a golden-angle **Fibonacci disk** (`angle = i * 2.399963…`, `r = clusterR * sqrt((i + 0.5) / count)`).
     - **Radial circular clamp** inside the simulation (`dist <= outerRadius`) so neither individual clusters nor the overall map flatten into squares.
4. **GraphRAG MCP tools (`apps/server/src/runtime/devtools-mcp-server.ts`):**
   - Add two read-only built-in MCP tools reusing `project-graph.ts` (zero duplication, zero SQL):
     - `graph_overview` (`{ projectId?, maxFiles? }`): returns node/edge counts, truncated flag, top hub nodes by degree, and community clusters with labels/sizes/top files.
     - `graph_context` (`{ path, hops?: 1 | 2, projectId?, maxFiles? }`): returns the real N-hop ego-graph context (center node, neighbors, typed edges, cluster members) for GraphRAG local retrieval.

## 2. Safety & Rules
- Blueprint written before code changes.
- Zero SQL outside `packages/db/`; zero hardcoded colors; zero native `<select>`.
- Git invocation strictly `spawnSync("git", args, { cwd })` with no shell interpolation.
- Existing `ThreadMenu` callers stay backwards-compatible (optional `snoozeOptions` / `onSnooze` props accepted or ignored cleanly without breaking callers).

## 3. Verification
- Unit tests in `apps/server/src/runtime/project-graph.test.ts`, `apps/console/src/lib/vaultGraph.test.ts`, and `apps/server/src/runtime/devtools-mcp-server.test.ts`.
- `pnpm -r build && pnpm -r typecheck && pnpm vitest run <targeted tests> && pnpm --filter @noodlecup/desktop run pack`.
