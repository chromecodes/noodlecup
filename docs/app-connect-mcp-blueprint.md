# Blueprint: App Connect MCP (`0.1` Step 6 — One-Click OAuth, Auto-Discovery & Health)

> Status: **Implemented** (verified by build, typecheck, and Vitest)
> Base commit: `6819ea0` (`main`)
> Roadmap slot: **`0.1` Step 6 — External App Integrations (App Connect MCP)** (`docs/roadmap.md`), connecting productivity/workspace apps (**Notion, Obsidian, Google Calendar, Gmail, Google Drive, Google Workspace, Outlook/M365, Slack, Discord, Linear, Jira, Asana, Airtable, HubSpot, Box, Dropbox, Figma, Stripe, Context7, Firecrawl, GitHub, Sentry, Vercel, Cloudflare, Supabase, Postgres, Playwright, Kubernetes, Grafana** — **explicitly skipping `n8n`**) — **not** remote Mobile Connect (`0.2`).

---

## 1. Timeline Check (`docs/roadmap.md` vs. Shipped `main` @ `6819ea0`)

`docs/roadmap.md` still reflects snapshot `ad9b647`. Actual status on `main`:

| Step | Phase | Actual Status on `main` | Remaining Gaps |
| :--- | :--- | :--- | :--- |
| **1** | Initial app setup | **Done** | — |
| **2** | Threads chat view | **Done** *(incl. workbench/app font scaling `6819ea0`, file links, VS Code icons, subagent trees, Git Graph+, time/calendar)* | Minor hands-on polish, optional Mermaid fullscreen |
| **3** | Tooling & MCPs | **Mostly done** *(T9.1, T9.4, T9.5, loopback bridge `79a65a9`, desktop `playwright-core` `cc718c4`)* | **Interactive OAuth connect/auto-discovery/refresh UI** ← *this blueprint* |
| **4** | Agentic features | **Mostly done** *(thread-native `spawn_subagent`/`subagent_*` + wake-ups, PR watch, scheduler, calendar/time, GraphRAG, memory, `request_secret`)* | Non-PR webhooks/triggers, dedicated live agent monitoring view |
| **5** | End-to-end dev → deploy | **Partial** (`git_pr`, `docker_*`, `k8s_*`, `service_control`, `logs_tail`, `env_check`, `http_request`, `deploy_smoke`, `browser_perf_metrics`, `test_runs`, SQLite) | Live `pg`/`mysql2`, Sentry/OTel helpers, deploy connectors (Vercel/Cloudflare/Fly/Railway), `@noodlecup/web` waitlist wiring |
| **6** | **App integrations (App Connect MCP)** | **NEXT** *(16 presets exist, `mcp-oauth.ts` backend primitives exist, UI & auto-discovery missing)* | **This blueprint** |

*(`0.2` Mobile Connect remains **held** on `mobile` / `c2cf985` & `e4d1c47` unless explicitly requested; T9.2 Headscale mesh coordinator is already on `main`.)*

---

## 2. Verified Current Gaps (Real Code Audit)

1. **No OAuth auto-discovery or Dynamic Client Registration (DCR):**
   - Remote HTTP presets (`notion`, `linear`, `github`, `sentry`, `vercel`, `cloudflare`, `jira`) already exist in [mcp-presets.ts](file:///home/hameed/projects/ai_software_development/noodlecup/apps/server/src/runtime/mcp-presets.ts).
   - [mcp-oauth.ts](file:///home/hameed/projects/ai_software_development/noodlecup/apps/server/src/runtime/mcp-oauth.ts) already provides PKCE `S256`, state store, URL validation, token exchange, expiry check, and refresh (`POST /api/mcp/servers/:id/oauth/start`, `GET /api/mcp/oauth/callback`, `POST /api/mcp/servers/:id/oauth/status`, `DELETE /api/mcp/servers/:id/oauth`).
   - **Missing:** RFC 9728 (`/.well-known/oauth-protected-resource`) + RFC 8414 (`/.well-known/oauth-authorization-server`) discovery, `WWW-Authenticate` header parsing on `401`, and RFC 7591 Dynamic Client Registration (`registration_endpoint`).
2. **No "Connect with OAuth" button in Settings UI:**
   - [McpServerSecretsPanel.tsx](file:///home/hameed/projects/ai_software_development/noodlecup/apps/console/src/components/settings/McpServerSecretsPanel.tsx) only renders metadata inputs, **Save OAuth**, **Check status**, and **Disconnect**. It never invokes `POST /api/mcp/servers/:id/oauth/start` or opens the provider consent URL.
3. **Missing verified endpoints, Obsidian preset, and structured auth metadata:**
   - `MCP_PRESETS` lacks `authKind` (`oauth_auto` | `oauth_manual` | `api_key` | `local_creds` | `none`), default `oauthScopes`, and setup notes (`oauthNotes`).
   - **Obsidian** is completely missing from `MCP_PRESETS`.
   - **Google Calendar** and **Gmail** currently point at third-party `npx` wrappers instead of Google's official managed remote HTTP MCP endpoints (`https://calendarmcp.googleapis.com/mcp/v1` and `https://gmailmcp.googleapis.com/mcp/v1`).
   - **Outlook / Microsoft 365** is missing (official Work IQ endpoint: `https://workiq.svc.cloud.microsoft/mcp`).

### Verified App Connect Catalog (Zero Fabricated URLs)

| App | Transport | Official / Verified Endpoint or Package | `authKind` | Setup Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Notion** | HTTP | `https://mcp.notion.com/mcp` | `oauth_auto` | Hosted Notion MCP; 1-click OAuth PKCE + DCR |
| **Linear** | HTTP | `https://mcp.linear.app/mcp` | `oauth_auto` | Hosted Linear MCP; 1-click OAuth PKCE |
| **GitHub** | HTTP | `https://api.githubcopilot.com/mcp/` | `oauth_auto` | Hosted GitHub MCP (or PAT in `Authorization` header) |
| **Jira / Atlassian** | HTTP | `https://mcp.atlassian.com/v1/sse` | `oauth_auto` | Hosted Atlassian Rovo MCP |
| **Sentry** | HTTP | `https://mcp.sentry.dev/mcp` | `oauth_auto` | Hosted Sentry MCP |
| **Vercel** | HTTP | `https://mcp.vercel.com` | `oauth_auto` | Hosted Vercel MCP |
| **Cloudflare** | HTTP | `https://mcp.cloudflare.com/mcp` | `oauth_auto` | Hosted Cloudflare MCP |
| **Google Calendar** | HTTP | `https://calendarmcp.googleapis.com/mcp/v1` *(fallback: `/mcp/v1self`)* | `oauth_manual` | Official Google Workspace MCP; requires user's Google Cloud OAuth 2.0 Client ID/Secret + enabling Calendar & Calendar MCP APIs (`x-goog-user-project` quota header optional). |
| **Gmail** | HTTP | `https://gmailmcp.googleapis.com/mcp/v1` *(fallback: `/mcp/v1self`)* | `oauth_manual` | Official Google Workspace MCP; requires user's Google Cloud OAuth 2.0 Client ID/Secret + enabling Gmail & Gmail MCP APIs. |
| **Microsoft 365 / Outlook** | HTTP | `https://workiq.svc.cloud.microsoft/mcp` | `oauth_manual` | Official Microsoft Work IQ unified MCP (mail, calendar, files); requires M365 work/school tenant + admin consent. |
| **Obsidian** | stdio | `npx -y @swarogan/obsidian-mcp-rest` *(env: `OBSIDIAN_API_KEY`, `OBSIDIAN_REST_URL`)* | `api_key` | No official core Obsidian MCP server; uses community **Local REST API** plugin (`https://127.0.0.1:27124` or HTTP `http://127.0.0.1:27123` for local dev without self-signed cert warnings). |
| **Slack** | stdio | `npx -y @modelcontextprotocol/server-slack` (`SLACK_BOT_TOKEN`, `SLACK_TEAM_ID`) | `api_key` | Bot token + Team ID in `SecretStore` |
| **Discord** | stdio | `npx -y discord-mcp-server` (`DISCORD_TOKEN`) | `api_key` | Bot token in `SecretStore` |
| **Supabase / Postgres / K8s / Grafana / Playwright** | stdio | Existing presets preserved | `api_key` / `local_creds` / `none` | Unchanged |
4. **Incomplete token lifecycle visibility & revocation:**
   - No explicit **Refresh token** endpoint/button, no honest expiry timestamp/state (`connected` | `expiring_soon` | `expired` | `needs_reauth` | `not_connected`) returned from `/oauth/status`, and `DELETE /api/mcp/servers/:id/oauth` clears local refs without best-effort RFC 7009 provider revocation.
5. **No one-shot post-connect verification:**
   - After OAuth callback succeeds, Noodlecup does not automatically run `test` (`tools/list`) to confirm the granted token actually works and populate discovered tools count.
6. **Stale `docs/roadmap.md`:**
   - Update `docs/roadmap.md` status markers to match `main` (`6819ea0`) when implementing.

---

## 3. Goals & Non-Goals

### Goals
- **One-click Connect for remote MCP servers** (Notion, Linear, GitHub, Sentry, Vercel, Cloudflare, Jira, Outlook/custom HTTP MCPs): click **Connect** → auto-discover OAuth metadata (RFC 9728 / RFC 8414) → auto-register client if DCR is advertised (or prompt cleanly for Client ID if not) → open system/in-app browser to consent → loopback callback exchanges PKCE `S256` code → stores tokens strictly in `SecretStore` → auto-tests `tools/list` → shows live status (`Connected · N tools · expires …`).
- **Clear non-OAuth setup flow** for API-key / local-creds stdio presets (Google Calendar, Gmail, Slack, Discord, Supabase, Postgres, Kubernetes, Grafana) — honest setup steps + write-only `SecretStore` fields + one-click **Test**.
- **Token lifecycle control:** status with honest expiry, manual **Refresh**, **Reconnect**, and **Disconnect** (best-effort RFC 7009 revoke + delete all `SecretStore` refs).
- **Zero secrets outside `SecretStore`:** tokens, client secrets, and DCR `client_secret` never touch SQLite, `session-*.json`, logs, or API responses.
- **Zero duplication:** reuse `validateOauthUrl`, `generatePkcePair`, `McpOauthStateStore`, `exchangeMcpOauthCode`, `refreshMcpOauthToken`, `mcp-gateway.ts` secret refs, `SecretStore`, `Badge`, `Dialog`, `Select`, `CopyButton`.

### Non-Goals
- Shipping bundled vendor OAuth client IDs/secrets in the repo (users register via DCR or their own OAuth app credentials).
- Rewriting `mcp-oauth-server.ts` (that's Noodlecup acting as an OAuth *provider* for `/mcp`; App Connect is Noodlecup acting as an OAuth *client* to external app MCPs).
- Changing `noodlecup-browser`, `noodlecup-devtools`, or `noodlecup-orchestration` bridges (`79a65a9`).
- Implementing Step 5 (`pg`/`mysql2`, deploy connectors) or merging held `mobile` branches.

---

## 4. Architecture & Design

### 4.1 Schema & Domain Contracts (`packages/domain`, `packages/db`)
Keep migrations minimal and append-only (**`MIGRATION_016_SQL`** in `packages/db/src/migrations.ts`, `"016"` in `MIGRATION_VERSIONS`):

- Add nullable metadata columns on `mcp_servers` (via `MIGRATION_016_SQL` + idempotent ensure helper in `client.ts`):
  - `oauth_issuer TEXT` (discovered issuer URL)
  - `oauth_registration_url TEXT` (discovered DCR endpoint)
  - `oauth_revocation_url TEXT` (discovered RFC 7009 endpoint)
  - `oauth_resource_url TEXT` (RFC 9728 protected resource URL)
  - `oauth_last_error TEXT` (redacted short human-readable failure reason — never tokens)
  - `oauth_last_tested_at INTEGER` (epoch ms of last successful `tools/list` probe)
  - `last_tool_count INTEGER` (real count from last `tools/list`, nullable)
- Extend `packages/domain/src/schemas.ts`:
  - `McpAuthKindSchema`: `"oauth_auto" | "oauth_manual" | "api_key" | "local_creds" | "none"`
  - `McpOauthHealthStateSchema`: `"not_connected" | "configured" | "connected" | "expiring_soon" | "expired" | "needs_reauth"`
  - Optional metadata on `McpPresetSchema`: `authKind`, `oauthScopes?: string[]`, `oauthNotes?: string`
  - Extend `McpServerRecordSchema` with the optional non-secret metadata fields above.
- **Note:** zero tokens/secrets in SQLite; `access_token`, `refresh_token`, `client_secret`, and `expires_at` remain strictly in `SecretStore` under existing `mcp:${serverId}:oauth:*` refs.

### 4.2 OAuth Discovery & DCR Client (`apps/server/src/runtime/mcp-oauth-discovery.ts` — *new*)
Pure, injectable-`fetch`, SSRF-safe helper reusing `validateOauthUrl`:

1. **`discoverMcpOauthMetadata(serverUrl, opts)`:**
   - Sends an unauthenticated probe (`POST`/`GET` with short timeout) and parses `WWW-Authenticate: Bearer ... resource_metadata="..."` if `401` is returned.
   - Fetches protected resource metadata (RFC 9728: `/.well-known/oauth-protected-resource` + path-suffixed variant).
   - Fetches authorization server metadata (RFC 8414: `/.well-known/oauth-authorization-server`, falling back to `/.well-known/openid-configuration`).
   - Validates every returned URL (`authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint`) through `validateOauthUrl` (`https://` only, or loopback `http://`; no embedded credentials).
   - Returns honest `{ ok: true, metadata }` or `{ ok: false, reason, details }` (e.g. `no_metadata_found`, `unsupported_server`, `invalid_endpoint_url`).
2. **`registerDynamicOauthClient(registrationUrl, input, opts)`:**
   - Calls RFC 7591 `POST` with `{ client_name: "Noodlecup", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }` (public PKCE client first; if provider requires confidential auth, surfaces clear honest error prompting user to enter Client ID/Secret).
   - Returns `{ clientId, clientSecret?, scopes? }` — `clientSecret` goes straight to `SecretStore`, never logged or persisted in SQLite.
3. **`revokeMcpOauthToken(revocationUrl, input, opts)`:**
   - Best-effort RFC 7009 `POST` form-encoded revocation (10s timeout); never blocks local disconnect if provider returns error/unsupported.

### 4.3 Server Routes & Lifecycle (`apps/server/src/app.ts`, `mcp-oauth.ts`, `mcp-gateway.ts`)
Reuse existing routes and add minimal missing endpoints:

- **`POST /api/mcp/servers/:id/oauth/discover`** *(new)*:
  - Runs `discoverMcpOauthMetadata(server.url)`.
  - Persists non-secret discovered URLs (`oauthAuthUrl`, `oauthTokenUrl`, `oauthIssuer`, `oauthRegistrationUrl`, `oauthRevocationUrl`, `oauthResourceUrl`, and supported scopes if not already overridden).
  - If `oauthClientId` is empty and `registration_endpoint` exists, optionally runs DCR when `{ registerClient: true }` is passed.
  - Returns updated server record + discovery summary (`supportsDcr`, `scopesSupported`, `requiresClientId`).
- **Enhance `POST /api/mcp/servers/:id/oauth/start`:**
  - If `oauthAuthUrl`/`oauthTokenUrl` are missing, auto-run discovery first.
  - If `oauthClientId` is missing and `oauthRegistrationUrl` is set, auto-run DCR first.
  - Passes RFC 8707 `resource` parameter when `oauthResourceUrl` is present (required by some MCP OAuth servers).
  - Returns `{ authorizeUrl, state, expiresAt, discovered, registeredClient }` (or crisp `400` with `reason: "client_id_required"` when manual credentials are needed).
- **Enhance `GET /api/mcp/oauth/callback`:**
  - After exchanging code and saving tokens in `SecretStore`, runs a bounded `mcpGateway.testServer(server.id)` probe to record `last_tool_count`, `oauth_last_tested_at`, and clear `oauth_last_error`.
  - Updates callback HTML (`renderOauthCallbackHtml`) to show real tool count or honest probe warning, and emits WS `{ type: "mcp_server_updated", serverId }` so open Settings UI refreshes automatically without manual polling!
- **Enhance `POST /api/mcp/servers/:id/oauth/status`:**
  - Returns `{ state: McpOauthHealthState, expiresAt, hasRefreshToken, scopes, lastError, lastToolCount, lastTestedAt }` (never token values!).
- **`POST /api/mcp/servers/:id/oauth/refresh`** *(new)*:
  - Forces token refresh via `refreshMcpOauthToken`. Marks `oauth_last_error` cleanly on `invalid_grant` / revoked refresh token (`needs_reauth`) without fabricating success.
- **Enhance `DELETE /api/mcp/servers/:id/oauth`:**
  - Best-effort RFC 7009 revoke using `oauthRevocationUrl` (if present) before deleting all 4 `SecretStore` refs and clearing `oauthConnected` / `oauthLastError`.
- **Enhance `POST /api/mcp/servers/:id/test`:**
  - Persists `last_tool_count` & `oauth_last_tested_at` (and clears/updates `oauth_last_error` honestly).
  - Refreshes expiring OAuth tokens automatically before connecting via `mcpGateway.resolveHeaderSecrets`.
- **Update `mcp-presets.ts`:**
  - Add **`obsidian`** preset (`@swarogan/obsidian-mcp-rest`, `OBSIDIAN_API_KEY`, `OBSIDIAN_REST_URL`, `authKind: "api_key"`, clear Local REST API plugin note).
  - Add **`outlook`** (`microsoft-365`) preset (`https://workiq.svc.cloud.microsoft/mcp`, `authKind: "oauth_manual"`, honest M365 tenant/admin consent note).
  - Upgrade **`google-calendar`** and **`gmail`** to Google's official managed remote HTTP MCP endpoints (`https://calendarmcp.googleapis.com/mcp/v1`, `https://gmailmcp.googleapis.com/mcp/v1`, with `/mcp/v1self` fallback noted in `oauthNotes` and optional `x-goog-user-project` header support).
  - Populate `authKind`, default `oauthScopes` (where verified), and concise `oauthNotes` across all presets.
  - Note: in `ToolsSection.tsx` / `McpPresetDialog.tsx`, render app icon/badge & setup steps purely from preset metadata (data-driven — zero hardcoded preset-ID `if/else` chains!).

### 4.4 Console UI (`apps/console/src/`) — Zero Overlap With Backend
Strict 3-tone OKLCH zinc, zero hardcoded hex/rgb/hsl, zero native `<select>`, reuse existing primitives (`Button`, `Badge`, `Dialog`, `Input`, `CopyButton`, `Alert`, `SettingsGroup`/`SettingsRow`):

1. **Pure helpers + tests (`apps/console/src/lib/mcpOauthUi.ts` + `.test.ts`):**
   - `deriveOauthHealthBadge(status)`: maps `McpOauthHealthState` → `{ label, tone }` (semantic token variants only).
   - `formatTokenExpiry(expiresAt, nowMs)`: honest relative expiry (`"Expires in 42m"`, `"Expired"`, `null` → `"Unknown"`).
   - `describePresetAuth(preset)`: maps `authKind` → label + concise hint text (data-driven from preset fields).
2. **`McpServerSecretsPanel.tsx` upgrade:**
   - Top status row: live health `Badge` (`Connected` / `Expiring soon` / `Expired` / `Needs sign-in` / `Not connected`), expiry label, last tool count, and `oauthLastError` calm inline alert when present.
   - Primary action bar for HTTP servers:
     - **Discover & Connect** (calls `/oauth/discover` if needed → `/oauth/start` → opens `authorizeUrl` via safe external launcher / desktop `openExternal` or browser popup; shows waiting state until WS `mcp_server_updated` arrives or user clicks **Check status**).
     - When `client_id_required` is returned: automatically expands the **OAuth App Credentials** form with clear guidance and highlights Client ID / Client Secret fields.
     - **Refresh** (calls `/oauth/refresh`), **Reconnect**, **Test**, and **Disconnect** (two-step `Dialog` confirm when connected — no `window.confirm`).
   - Collapsible **Advanced OAuth metadata** (Client ID, write-only Client Secret, Auth URL, Token URL, Issuer, Scopes) — kept clean and unobtrusive for one-click servers.
3. **App Connect Gallery (`McpPresetDialog.tsx` upgrade — accessible from `Settings → Tools`):**
   - Clean searchable gallery of external apps (Notion, Obsidian, Google Calendar, Gmail, Microsoft 365 / Outlook, Slack, Discord, Linear, Jira, GitHub, Sentry, Vercel, Cloudflare, etc.) with category filter chips (`All`, `Comms & Productivity`, `Dev`, `Database`, `Deploy & Infra`, `Observability`).
   - Display data-driven `authKind` badge (`1-click OAuth` / `OAuth App` / `API Key` / `Local Creds` / `No Auth`), required secret key names / `oauthNotes`, and official docs link on each app card.
   - Clicking **Connect** on a preset creates the server row and jumps straight into its auth flow (auto-triggering **Discover & Connect** for `oauth_auto` apps, or opening the credential/API-key inputs for `oauth_manual` / `api_key` apps like Google Calendar, Obsidian, Slack).
4. **`ToolsSection.tsx` & `api.ts`:**
   - Add typed API methods (`discoverMcpOauth`, `startMcpOauth`, `refreshMcpOauth`, updated `updateMcpOauthStatus`).
   - Subscribe to WS `mcp_server_updated` so the status flips from `Waiting for sign-in…` → `Connected · N tools` immediately after browser callback completes.
   - Add subtle **Needs sign-in** / **Expired** / **Connected** badge right on each server row (monochrome + semantic status tokens).

---

## 5. Parallel Split (Zero File Overlap)

If split across two workers in isolated worktrees:
- **Track A (Backend):** `packages/domain/**`, `packages/db/**`, `apps/server/**`, `docs/roadmap.md`
- **Track B (Frontend):** `apps/console/src/**` (using mirrored optional fields in `connectionsTypes.ts` with `optionalReq` degradation so Track B compiles standalone against current `main`).

*(Or run cleanly in a single worker since total surface is compact: ~6 backend files + ~5 console files + tests.)*

---

## 6. Verification & Acceptance Matrix

1. **Build, typecheck, full test suite:** `pnpm -r build && pnpm -r typecheck && pnpm test`
2. **Backend unit & integration tests:**
   - `mcp-oauth-discovery.test.ts` *(new)*: RFC 9728 + RFC 8414 discovery, `WWW-Authenticate` parsing, non-HTTPS/credential URL rejection, DCR public client flow + secret-to-`SecretStore` only, RFC 7009 best-effort revocation.
   - `mcp-oauth.test.ts`: RFC 8707 `resource` param, `invalid_grant` → honest `needs_reauth` + `oauthLastError`, auto-refresh on expired token before `test`, zero token values in responses/logs/SQLite.
   - `t8-routes.test.ts` / migration tests: `"016"` idempotency.
   - `mcp-gateway.test.ts`: `last_tool_count` & `oauth_last_tested_at` persistence; WS `mcp_server_updated` emitted on callback.
3. **Frontend unit tests:**
   - `mcpOauthUi.test.ts` *(new)*: health badge derivation, expiry formatting, data-driven preset auth descriptions.
4. **Static audits:**
   - Zero hardcoded hex/rgb/hsl in touched console files; zero native `<select>`; zero `window.confirm`; zero SQL outside `packages/db/`; zero secrets written outside `SecretStore`.
5. **Live QA note:**
   - Test end-to-end against a local mock OAuth 2.0 + MCP HTTP server in Vitest (discovery → DCR → authorize → PKCE callback → `tools/list` → expiry refresh → revoke), and test one real hosted MCP endpoint (e.g. Notion or Linear) interactively once repacked.

---

## 7. Open Decisions for Review

1. **Execution mode:** Single agent on one worktree branch, or split Track A (Backend) + Track B (Frontend) in parallel?
2. **Browser launch for OAuth consent:** Open the provider consent URL in the **system external browser** (recommended for existing logged-in Google/Notion/GitHub cookies + passkeys/2FA) vs. in-app Browser tab?
3. **Obsidian default option:** Connect via **Local REST API plugin** (`@swarogan/obsidian-mcp-rest`), or also offer a direct read/write local vault-folder option alongside Noodlecup's existing Vault?
4. **Roadmap sync:** Update stale status markers in `docs/roadmap.md` to match `main` (`6819ea0`).

---

## 8. Addendum — Bundled Official Integration Brand Icons

- Stored 29 local SVG brand logos under `apps/console/src/assets/logos/integrations/<presetId>.svg` (zero runtime external fetches; bundled cleanly by Vite; sourced from CC0/MIT Iconify `logos`, `simple-icons`, `gilbarbara/logos`, and MDI flame for Firecrawl).
- Shared component `apps/console/src/components/IntegrationIcon.tsx` loads them data-driven via `import.meta.glob` (no manual switch/import sprawl), applies dark-theme contrast inversion only to monochrome dark-ink marks (`github`, `linear`, `sentry`, `vercel`), and falls back to monochrome `lucide-react` `Blocks` for custom servers.
- Reused in `IntegrationsSection.tsx` (cards + Manage dialog) and `McpPresetDialog.tsx`.
