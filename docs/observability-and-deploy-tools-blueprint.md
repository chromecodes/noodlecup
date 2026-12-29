# Blueprint: Observability Tools, Deploy Platform Connectors & Browser-Backed `deploy_smoke`

**Status:** Implemented
**Worktree branch:** `t3/plan-a-observability-deploy-connectors` (parallel-safe with `331d6df` priority dev tools, themes delegate, and Plan B webhooks/tool-profiles/UI-debug)
**File ownership (zero-overlap guarantee):** only the files listed in §8 are created/edited. `app.ts`, `devtools-mcp-server.ts`, and `internal-mcp-bridge.ts` are **not** touched; integration wiring notes live in §7.

---

## 1. Goal

Ship the observability + deploy-platform slice of roadmap step 5 (End-to-end dev → deploy) as clean, self-contained, fully tested server runtime modules plus MCP tool definitions and a Fastify route plugin:

- **Observability:** honest Sentry issue lookups and OTLP/Jaeger/Tempo-style span summaries.
- **Deploy connectors:** normalized status/logs for Vercel, Cloudflare, Fly, Railway — API mode when a `SecretStore` token exists, safe CLI fallback otherwise.
- **Browser-backed `deploy_smoke`:** real headless-browser verification (console errors, network errors, Core-Web-Vitals-style metrics) with an injectable runner seam.
- **MCP tools:** 5 new tool definitions ready to merge into the internal MCP surface after `331d6df` lands.
- **Fastify routes:** `/api/ops/*` endpoints exposing the same engines to the console.

**Honesty rule (hard):** when tokens, CLIs, endpoints, or the browser are missing, results say so explicitly (`configured: false` / `available: false` / `null` metrics with a reason). Nothing is ever fabricated — no synthetic issues, spans, deployments, latencies, or vitals. `null` stays `null`.

## 2. Reused conventions (inspected before writing code)

| Concern | Reuse |
|---|---|
| SSRF / URL validation | `isAllowedHttpTarget`, `isAllowedHttpTargetWithOrigins`, `isLoopbackHttpHostname` from `apps/server/src/runtime/http-request.ts` |
| Secret redaction | `redactValues`, `isSensitiveHeaderName`, `REDACTED_HEADERS` from the same module |
| Safe subprocess | `runSpawnCapture` / `spawnMissingCli` from `apps/server/src/runtime/spawn-capture.ts` (explicit argv, never a shell, SIGTERM→SIGKILL timeout, bounded capture, ENOENT detection) |
| Secrets | `SecretStore` interface from `apps/server/src/secrets/store.ts`, injected as a dependency; refs are namespaced strings (`observability:sentry-api-token`, `deploy:<provider>-token`) |
| MCP tool shape | JSON-Schema `inputSchema` blocks with `additionalProperties: false`, same as `DEVTOOLS_TOOL_DEFINITIONS`; here derived from zod v4 schemas via `z.toJSONSchema()` so validation and schema never drift |
| Route plugin shape | `registerCalendarRoutes(app, ctx)` pattern: pure function receiving `FastifyInstance` + deps context, no SQL, no `app.ts` edits |
| Browser seam | Mirrors `BrowserService` capabilities used by the existing fetch-based `deploy_smoke` `checkBrowser` hook (`open`, `consoleLogs`, `networkErrors`, `perfMetrics`, `closeTab`) but as an injectable interface so tests never launch a browser |

## 3. Module designs

### 3.1 `observability-tools.ts`

**`fetchSentryIssues(opts) -> SentryIssuesResult`**

- Inputs: `secretStore`, `org` (required), `project?`, `limit?` (clamped `1..50`, default `10`), `tokenRef?` (default `observability:sentry-api-token`), `baseUrl?` (default `https://sentry.io`; **HTTPS enforced** except loopback http for self-hosted testing), `timeoutMs?` (clamped `500..30_000`), injectable `fetchImpl`, `query?` (Sentry search filter), `environment?`.
- Missing org / store / token ⇒ `{ ok:false, configured:false, issues:[], error }` (explicit reason, HTTP never called).
- Path: `/api/0/projects/{org}/{project}/issues/` when `project` given, else `/api/0/organizations/{org}/issues/`. Auth: `Authorization: Bearer <token>`.
- Maps real fields only: `id, shortId, title, level, status, count, userCount, firstSeen, lastSeen, permalink`. Unknown/absent fields map to `null`, never defaults.
- Every error string passes through `redactValues(text, [token])`; response sensitive headers are never echoed. Non-2xx ⇒ `{ ok:false, configured:true, issues:[], error:"Sentry API returned <status> …" }`. Malformed JSON ⇒ honest parse error. Timeout ⇒ `AbortSignal.timeout`.

**`summarizeOtelData(opts) -> OtelSummaryResult`**

- Two data modes, both honest:
  - `spans` input: bounded JSON value accepted directly (array or object; also a JSON string ≤ 2 MB).
  - `endpoint`: allowlisted/validated URL (loopback unless `allowRemote: true`, reusing `isAllowedHttpTarget`), optional bearer token via `secretStore`/`tokenRef`, injectable `fetchImpl`, bounded response (≤ 2 MB) and timeout.
- `normalizeOtelPayload` walks the shapes real backends emit: OTLP JSON (`resourceSpans[].scopeSpans[].spans[]`, duration from `startTimeUnixNano`/`endTimeUnixNano`), Jaeger API (`data[].spans[]` with µs `duration`, `processes` map for `serviceName`), and flat span arrays. Unparseable ⇒ `ok:false` with reason, zero invented numbers.
- `summarizeNormalizedSpans` (pure, exported): `spanCount`, `errorCount` (span `status.code === "ERROR" | 2`, `status === "error"`, `error` tag/attribute truthy), durations in ms, nearest-rank `p50Ms`/`p95Ms` (index `ceil(p·n)−1` over sorted finite durations), top-`limit` slowest spans `{ name, serviceName, durationMs }`. Empty ⇒ counts `0`, percentiles `null`.

### 3.2 `deploy-connectors.ts`

- `DeployProvider = "vercel" | "cloudflare" | "fly" | "railway"`; data-driven `PROVIDERS` registry table (CLI binary, token ref, docs) — no per-provider `if` chains in handlers.
- `fetchDeployStatus(provider, opts) -> DeployStatusResult` and `fetchDeployLogs(provider, opts) -> DeployLogsResult`, both `{ ok, configured, available, method: "api"|"cli"|"none", provider, deployments?, logs?, error }`.
- **API mode** (token resolves from `SecretStore`): HTTPS-only bounded `fetch` against official endpoints, injectable `fetchImpl`, timeout, token redacted from all errors:
  - Vercel `GET https://api.vercel.com/v6/deployments?limit=N[&teamId=]` (Bearer) → `deployments[]`.
  - Cloudflare `GET https://api.cloudflare.com/client/v4/accounts/{accountId}/workers/scripts` (Bearer; `accountId` required input) → Workers scripts as deployments.
  - Fly `POST https://api.fly.io/graphql` (`apps(first:N){nodes{name,status,deployed,createdAt}}`, Bearer).
  - Railway `POST https://backboard.railway.com/graphql/v2` (`projects{edges{node{id,name,createdAt}}}`, Bearer).
- **CLI mode** (no token): `runSpawnCapture` with explicit argv — `vercel ls --json` / `vercel logs <deployment>`; `wrangler deployments list`; `flyctl apps list` / `flyctl logs -a <app>`; `railway status` / `railway logs`. JSON outputs parsed when valid; otherwise bounded raw text in `logs`. ENOENT ⇒ `{ configured:false, available:false, method:"none", error:"<cli> CLI not installed" }`.
- `redactSecrets(text, secrets)` helper (wraps `redactValues`) guards every error/log string.

### 3.3 `deploy-smoke-browser.ts`

- `DeploySmokeBrowserRunner` interface: `open(url) -> { tabId?, url?, httpStatus? }`, `consoleLogs({limit})`, `networkErrors({limit})`, `perfMetrics({tabId?})`, `closeTab(tabId?)` — matches `BrowserService`'s public capabilities, injectable so tests use a fake runner.
- `runDeploySmokeBrowser(url, opts)`:
  - URL validated with `isAllowedHttpTarget` (http/https only; loopback unless explicit `allowRemote: true`).
  - `runner` missing ⇒ `{ ok:false, browserAvailable:false, …, error:"browser session not available" }` — never a fabricated pass.
  - Tab opened, then console logs (errors filtered by `level === "error"`) and network errors collected bounded; `perfMetrics` mapped to `vitals { ttfbMs, dclMs, loadMs, lcpMs, cls } | null` (null when unsupported — mirrors `BrowserPerfMetrics` honesty). `httpStatus` taken from the runner when provided, else a bounded same-URL fetch probe (body cancelled; failure ⇒ `null`).
  - `ok = opened && consoleErrorCount === 0 && networkErrorCount === 0` (http status alone never marks ok).
  - `closeTab` runs in `finally`, always; close errors never mask the report.

### 3.4 `ops-mcp-tools.ts`

- `OPS_MCP_TOOLS`: 5 definitions (`observability_sentry_issues`, `observability_otel_summary`, `deploy_status`, `deploy_logs`, `deploy_smoke_browser`) with `inputSchema` derived from zod v4 schemas via `z.toJSONSchema` (single source of truth, `additionalProperties:false` semantics preserved).
- `createOpsMcpHandler(deps) -> { tools, call(name, args) }`: `call` validates args with the same zod schemas and dispatches to the three engines. Unknown tool ⇒ throws (JSON-RPC wrapper upstream reports it, same as `DevtoolsMcpHandler`). Deps: `secretStore?`, `fetchImpl?`, `spawnImpl?`, `browserRunner?`, `allowRemote?`.

### 3.5 `ops-routes.ts`

- `registerOpsRoutes(app, ctx)` with `ctx = { secretStore?, fetchImpl?, spawnImpl?, browserRunner?, allowRemote? }`:
  - `GET /api/ops/observability/sentry` (query: `org`, `project?`, `limit?`, `tokenRef?`, `baseUrl?`, `timeoutMs?`)
  - `POST /api/ops/observability/otel` (body: `endpoint? | spans?`, `tokenRef?`, `timeoutMs?`, `limit?`, `allowRemote?`)
  - `GET /api/ops/deploys/status` (query: `provider`, `limit?`, `teamId?`, `accountId?`, `timeoutMs?`)
  - `GET /api/ops/deploys/logs` (query: `provider`, `deployment?`, `app?`, `timeoutMs?`)
  - `POST /api/ops/deploys/smoke` (body: `url`, `allowRemote?`, `timeoutMs?`)
- Validation failures / bad provider ⇒ `400 { error }`. Engine results (unconfigured, failed, honest errors) are `200` with `ok:false` payloads — operational outcomes, not HTTP faults. SSRF-rejected URLs ⇒ `400`.

## 4. Testing plan (zero real network, zero real browsers, zero real CLIs)

- Injected `fetchImpl` returning canned `Response`s; injected `spawnImpl` returning canned `SpawnCaptureResult`s; fake runner objects for the browser seam; `createSecretStore({ backend:"encrypted-file", homeDir: tmpdir })` for token resolution.
- Coverage: unconfigured (no token / no store), happy path (field mapping, span math incl. p50/p95 nearest-rank), redaction (token never in errors/logs), SSRF rejection (remote blocked without `allowRemote`, non-http(s) protocol), CLI `ENOENT` honesty, API HTTP error codes, browser-unavailable and browser-error paths, `closeTab` in `finally` (even when open/collection throws), route-level `app.inject()` for all five endpoints including 400 validation paths.

## 5. `docs/roadmap.md` refresh

- Update step 3 with the real shipped tool counts on `main` (75 built-in: browser 27, devtools 38, orchestration 10; HTTP `/mcp` 4) and App Connect (29 presets + `Settings → Integrations`).
- Reflect shipped: UI Guide Harness section, Focus Mode, loop-safe subagents (`DEFAULT_SUBAGENT_MAX_DEPTH = 4`).
- Note `331d6df` (priority dev tools: live pg/mysql2 drivers, `perf_smoke` + bundle-size, health monitors, honest waitlist) as **in progress** until merged.
- Fix the broken line-38 blueprint link (`phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md` does not exist) to point at the real `phase-t9-backend-full-plan.md` / `phase-t9-frontend-ui-full-plan.md`.
- Keep the status rule honest: this worktree's Plan-A items are not marked Done until merged.

## 6. Verification gates

1. `pnpm -r build` exit 0.
2. `pnpm -r typecheck` exit 0.
3. `pnpm vitest run` over the five new test files — all green, exact counts reported.
4. Static audit of every created/modified file: zero hardcoded hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm`, zero SQL, zero secrets/tokens/keys in code, logs, or responses.
5. Single clean commit on the worktree branch; no push, no merge.

## 7. Integration wiring (applied by the parent after `331d6df` merges)

```ts
// apps/server/src/app.ts (after registerCalendarRoutes):
import { registerOpsRoutes } from "./runtime/ops-routes.js";
registerOpsRoutes(app, { secretStore, allowRemote: false });
```
```ts
// apps/server/src/runtime/internal-mcp-bridge.ts (deps + DevtoolsMcpHandler-style context):
import { createOpsMcpHandler } from "./runtime/ops-mcp-tools.js";
const opsMcp = createOpsMcpHandler({ secretStore, browserRunner: browserServiceDeploySmokeRunner(browserService) });
```

`browserServiceDeploySmokeRunner` is a ~15-line adapter (owned by the parent thread) mapping `BrowserService.open/consoleLogs/networkErrors/perfMetrics/closeTab` onto `DeploySmokeBrowserRunner`; the engines and tool definitions here need no further changes.

## 8. Owned files

- `docs/observability-and-deploy-tools-blueprint.md` (this file)
- `docs/roadmap.md` (refresh)
- `apps/server/src/runtime/observability-tools.ts` + `observability-tools.test.ts`
- `apps/server/src/runtime/deploy-connectors.ts` + `deploy-connectors.test.ts`
- `apps/server/src/runtime/deploy-smoke-browser.ts` + `deploy-smoke-browser.test.ts`
- `apps/server/src/runtime/ops-mcp-tools.ts` + `ops-mcp-tools.test.ts`
- `apps/server/src/runtime/ops-routes.ts` + `ops-routes.test.ts`
