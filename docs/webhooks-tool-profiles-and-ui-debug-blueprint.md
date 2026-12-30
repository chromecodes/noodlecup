# Blueprint — Plan B: Generic HMAC Webhooks, MCP Tool Context-Budget Profiles & Frontend Debug Polish

Status: **Implemented** (see §Integration Wiring at the bottom for the exact post-`331d6df` wiring steps).

Scope guard: this plan is fully self-contained — it touches **only** the files listed in §File Ownership.
Zero overlap with Plan A (observability/deploy), the themes delegate, or unmerged `331d6df`
(priority dev tools). Zero SQL outside `packages/db/`; zero plaintext secrets on disk.

## File Ownership (parallel-worktree conflict avoidance)

| File | Kind | Purpose |
|---|---|---|
| `docs/webhooks-tool-profiles-and-ui-debug-blueprint.md` | new | this blueprint |
| `apps/server/src/runtime/event-webhooks.ts` | new | HMAC verification, sliding-window limiter, `WebhookSourceStore` |
| `apps/server/src/runtime/event-webhooks.test.ts` | new | core unit tests |
| `apps/server/src/runtime/webhook-routes.ts` | new | Fastify route plugin (CRUD + ingest) |
| `apps/server/src/runtime/webhook-routes.test.ts` | new | `app.inject()` route tests |
| `apps/server/src/runtime/tool-profiles.ts` | new | context-budget profile definitions + pure helpers |
| `apps/server/src/runtime/tool-profiles.test.ts` | new | profile tests (names cross-checked against the real catalog) |
| `apps/console/src/lib/reactSourceGrab.ts` | new | React fiber → source-pointer grabber (browser-safe, pure) |
| `apps/console/src/lib/reactSourceGrab.test.ts` | new | synthetic fiber fixtures |
| `apps/console/src/lib/previewAnnotations.ts` | new | percentage-coordinate region annotation model |
| `apps/console/src/lib/previewAnnotations.test.ts` | new | model tests |
| `apps/console/src/components/preview/PreviewAnnotationsOverlay.tsx` | new | drag-to-pin overlay (token-styled) |
| `apps/console/src/components/settings/ToolProfilesAndWebhooksCard.tsx` | new | settings card (props-injected, zero `api.ts` edits) |

**Untouched by design:** `packages/**`, `apps/web/**`, `apps/desktop/**`, `apps/server/src/app.ts`,
`devtools-mcp-server.ts`, `internal-mcp-bridge.ts`, `mcp-gateway.ts`, `observability-tools*`, `deploy-*`,
`ops-*`, `apps/console/src/theme.css`, `prefs*`, `themeRegistry*`, `AppearanceSection.tsx`,
`ServicesSection.tsx`, `HealthMonitorsCard.tsx`, `api.ts`, held branches `mobile` (`c2cf985`) / `e4d1c47`.

## Part 1 — Generic HMAC-Verified Event Webhooks

### 1.1 Providers & signature schemes (`event-webhooks.ts`)

All schemes compute HMAC-SHA256 over the **exact raw request bytes** and compare with
`crypto.timingSafeEqual` behind a length-equality guard (a dummy comparison burns the same
time when lengths differ, so comparison timing does not leak prefix-match info).

| Provider | Signature header | Covered bytes | Event header | Notes |
|---|---|---|---|---|
| `generic` | `x-noodlecup-signature: sha256=<hex>` | if `x-noodlecup-timestamp` present: `<timestamp>.<rawBody>`, else `<rawBody>` | `x-noodlecup-event` (optional) | optional ±5 min replay window, enforced **only** when the timestamp header is present |
| `github` | `x-hub-signature-256: sha256=<hex>` | `<rawBody>` | `x-github-event` | GitHub webhooks format |
| `sentry` | `sentry-hook-signature: <hex>` (no `sha256=` prefix) | `<rawBody>` | `sentry_hook_resource_type` | Sentry webhook format |

Verification returns a machine-readable `reason` (`missing_signature`,
`invalid_signature_format`, `signature_mismatch`, `missing_timestamp`, `invalid_timestamp`,
`replay_window_expired`) and **never** echoes secret material or the expected digest.

### 1.2 Hardening

- **Payload cap** `MAX_WEBHOOK_PAYLOAD_BYTES = 256 * 1024` (256 KB) — enforced in the ingest route
  before verification (`413`).
- **Per-source rate limiting** — `createSlidingWindowLimiter({ windowMs, max })`: per-key array of
  recent timestamps, pruned on access. Default 60 req / 60 s per source → `429` + `retryAfterSec`.
- **Zero secret leakage** — sources on disk carry `secretRef` only (a reference into `SecretStore`).
  The store write path additionally strips any defensive `secret`-like keys, and the raw file is
  asserted secret-free in tests. Responses and error logs never include secret values or digests.
- **Event-type allowlist** — `eventAllowlist: string[]`; empty = accept all. Mismatch returns
  `202 { accepted: false, reason: "event_not_allowed" }` (a filter, not an auth failure — no retry storm).
- **`onVerifiedEvent` callback seam** — the route awaits
  `ctx.onVerifiedEvent({ source, provider, event, byteLength, receivedAt })`; a future integration
  uses it to wake/launch a thread and record an audit event. Handler throw → `500`.

### 1.3 `WebhookSourceStore`

Clean interface + atomic file adapter:

```ts
interface WebhookSourceStore {
  list(): WebhookSource[];
  get(id): WebhookSource | null;
  create(input: NewWebhookSource): WebhookSource;
  patch(id, patch): WebhookSource | null;
  delete(id): boolean;
}
createFileWebhookSourceStore({ file }) // atomic temp-file-then-rename, mode 0600
```

- Persisted at `<noodlecupHome>/webhooks.json` (`mode 0600`, parent dir created `0700`-friendly via
  recursive mkdir; file `JSON.stringify({ version: 1, sources }, null, 2)`).
- **Atomicity**: write to `${file}.tmp-<pid>-<rand>` → `rename` (same-dir rename is atomic on
  POSIX/Windows). Corrupt / missing file → empty store on load (never throws on read).
- **Zero SQL** — flat JSON now; a future SQLite migration (a `webhook_sources` table in
  `packages/db/src/schema.ts` + idempotent `MIGRATION_00N_SQL`) would swap only the adapter
  behind this interface. Documented, not implemented (keeps `packages/**` untouched here).

### 1.4 Fastify routes (`webhook-routes.ts`)

`registerWebhookRoutes(app, ctx)` with `ctx = { store, secretStore, onVerifiedEvent?, limiter?, now?, maxBodyBytes? }`:

- `GET  /api/webhooks/sources` → `{ sources: [{ id, name, provider, enabled, eventAllowlist, hasSecret, createdAt, updatedAt }] }` — `hasSecret` via `secretStore.get(ref) !== null`; **never** the ref or value.
- `POST /api/webhooks/sources` → zod-validated `{ name, provider, secret, enabled?, eventAllowlist? }`; secret → `SecretStore` under `webhook:<id>:secret`; `201` created metadata.
- `PATCH /api/webhooks/sources/:id` → optional fields; `secret` present → rotate in `SecretStore`.
- `DELETE /api/webhooks/sources/:id` → removes row **and** secret ref.
- `POST /api/webhooks/ingest/:sourceId` → **raw body preserved** via an encapsulated
  `addContentTypeParser("*", { parseAs: "buffer" })` inside a `app.register(...)` scope, so JSON
  parsing elsewhere in the app is unaffected. `req.body` arrives as the exact `Buffer` bytes.

Statuses: `404` unknown source · `409` disabled source · `413` oversized · `429` rate-limited ·
`401` any signature failure (generic message + machine `reason`) · `202` allowlist mismatch ·
`200 { accepted: true }` verified.

## Part 2 — MCP Tool Context-Budget Profiles (`tool-profiles.ts`)

Pure, dependency-free module. Profiles are data-driven over the **real** built-in MCP tool names
(verified against `packages/browser/src/mcp-server.ts`, `devtools-mcp-server.ts`,
`orchestration/mcp-server.ts` — same catalog `uiGuideHarness.ts` ships):

- `minimal` (16 tools): core read/check/subagent/memory — `web_search`, `web_fetch`, `browser_open`,
  `browser_snapshot`, `browser_click`, `browser_type`, `run_checks`, `logs_tail`, `spawn_subagent`,
  `subagent_status`, `subagent_cancel`, `delegate_task`, `memory_save`, `memory_search`,
  `memory_get`, `time_now`.
- `frontend`: whole `browser` server (27) + UI verification helpers `html_preview`, `html_render`
  + `run_checks` + `graph_overview`, `graph_context` + `memory_*`.
- `backend_infra`: whole `devtools` (38: DB/docker/k8s/health/observability/deploy/PR) + whole
  `orchestration` (10) servers.
- `full`: everything (all three servers).

Helpers (all pure):

- `resolveToolProfile(id)` → def or `null` (honest unknown-id handling).
- `filterToolsByProfile(tools, profile, overrides?)` — tools are `{ name, server? }`; server-scoped
  inclusion matches `server`, explicit names always match. Overrides
  `{ include?, exclude? }` applied last (exclude wins).
- `mergeProfileOverrides(...layers)` — folds `global → project → thread` override layers
  (includes concat-dedupe, excludes concat-dedupe, exclude beats include).
- `estimateToolSchemaTokens(tools)` — **honest approximation**: `Math.ceil(chars / 4)` over
  `name + description + inputSchema` JSON. Estimates are surfaced with a `~` prefix everywhere;
  never claimed as exact tokenizer output.
- `summarizeToolProfiles(tools)` — per-profile `{ count, estTokens, reductionPct }` vs full.
- `formatTokenEstimate(n)` → `"~1,234"` (the `~` lives in one place).

`tool-profiles.test.ts` cross-checks every profile tool name against
`BUILTIN_TOOL_CATALOG` from `apps/console/src/lib/uiGuideHarness.ts` (runtime file read of the
harness source, so the server build's `rootDir` stays clean; the catalog is the verified
single source of tool names) so **zero invented tool names** and zero drift between server
profiles and the console catalog.

## Part 3 — React Source / Fiber Grabber (`reactSourceGrab.ts`, console)

Browser-safe, React-runtime-free. Complements `uiContextChip.ts` (whose `ReactSourcePointer`
arrives from browser-tooling capture): this helper walks **live in-page DOM** fibers.

- `extractReactSourceFromElement(el)` — finds `__reactFiber$*` / `__reactInternalInstance$*` own
  keys, walks `return` up (cycle-guarded `Set`, depth cap 50) collecting
  `{ componentName, fileName, lineNumber, columnNumber }` frames from `_debugSource`
  (`fileName`, `lineNumber`, `columnNumber`) + `_debugOwner` / `elementType` names.
- **Honest degradation**: `null` when there is no fiber (non-React element) **or** no frame in the
  chain carries a debug file path (production builds) — never fabricates paths/lines.
- `formatReactSourceChip(info)` → `` `<Component> at path/file.tsx:42:5` `` copy-ready snippet;
  `null` when nothing usable exists.

## Part 4 — Preview Region Annotations (`previewAnnotations.ts` + overlay component)

- Percentage coordinates (`0..100`) so pins scale across desktop/mobile viewports.
- `createAnnotation` (clamped, id/createdAt stamped), `clampAnnotationRect` (0..100 clamp, min size),
  `formatAnnotationsMarkdown` (copy-ready prompt block listing each pin's % rect + note),
  `serializeAnnotations` / `parseAnnotations` (round-trip; rejects malformed input honestly with `null`).
- `PreviewAnnotationsOverlay.tsx` — token-styled (`var(--primary)`, `var(--popover)`,
  `var(--border)`, …; **zero** hardcoded colors), lucide monochrome icons only.
  - **T3 Code bug 29664 avoidance**: when annotation mode is active the canvas overlay sits above the
    preview surface, `stopPropagation()` + `preventDefault()` on all pointer/mouse/click/keydown
    events, and drag uses pointer capture — a pin click can never reach (or dismiss) an underlying
    page dialog/button. Teardown on every exit path.
  - Inline edit card (Input for note, Save/Delete buttons — zero `window.confirm`, zero native
    `<select>`), `CopyButton` for the markdown, `onSendToComposer?(markdown)` seam.

## Part 5 — Settings UI Card (`ToolProfilesAndWebhooksCard.tsx`)

Standalone, fully **props-injected** (no `api.ts` import/edit → zero conflict with `331d6df`):

- Profile group: `ui/select.tsx` Select for the default profile + one row per profile with honest
  `count` badge and `~tokens` / reduction line (from server-computed `summarizeToolProfiles` data).
- Webhook group: source rows (provider `Badge`, enabled `Switch`, `hasSecret` indicator),
  add/edit `Dialog` (name `Input`, provider `Select`, secret `Input`, allowlist `Input`),
  delete via **two-step `Dialog` confirm**, `CopyButton` for the ingest URL.
- Composes `SettingsGroup`, `Badge`, `Button`, `Switch`, `Input`, `Dialog`, `Select`, `CopyButton` only.

## Verification Plan

1. `pnpm -r build` → exit 0; `pnpm -r typecheck` → exit 0.
2. Vitest green for the five new test files (exact counts reported).
3. Static audit over all created files: zero hardcoded hex/rgb/hsl, zero native `<select>`,
   zero `window.confirm`, zero SQL, zero secrets.

## Integration Wiring (after `331d6df` merges — exact steps, not done here by design)

1. **`apps/server/src/app.ts`** (2 lines + 1 block):
   - import `{ createFileWebhookSourceStore } from "./runtime/event-webhooks.js"` and
     `{ registerWebhookRoutes } from "./runtime/webhook-routes.js"`;
   - after the `registerCalendarRoutes(...)` block (~line 3554):
     ```ts
     registerWebhookRoutes(app, {
       store: createFileWebhookSourceStore({ file: join(home, "webhooks.json") }),
       secretStore,
       onVerifiedEvent: (e) => { /* wake/launch thread by e.source + auditLog(...) */ },
     });
     ```
2. **`apps/server/src/runtime/mcp-gateway.ts`** (tool list assembly): filter built-in tool lists with
   `filterToolsByProfile(tools, threadProfileId, mergedOverrides)` before registering them on the
   MCP server session; expose the chosen profile id in the session config.
3. **`apps/console` BrowserTab / preview host**: mount `<PreviewAnnotationsOverlay>` over the
   preview surface; on capture, enrich chips with `extractReactSourceFromElement(el)` and attach
   `formatAnnotationsMarkdown` output via the existing composer-draft seam.
4. **`apps/console/src/components/settings/ToolsSection.tsx`** (or the `331d6df` successor): render
   `<ToolProfilesAndWebhooksCard>` with `summarizeToolProfiles(liveTools)` output and the webhook
   CRUD callbacks hitting the new `/api/webhooks/*` endpoints.
