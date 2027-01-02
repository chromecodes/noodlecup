# Listening Ports Discovery & Kill Blueprint

**Status:** Active  
**Scope:** `@noodlecup/server` (`port-killer.ts`, `app.ts`), `@noodlecup/console` (`api.ts`, `workspaceOverview.ts`, `ListeningPortsList.tsx`, `WorkspaceOverviewPopover.tsx`, `ProcessesCard.tsx`, `Timeline.tsx`)  
**No DB migrations required. No mobile changes. Zero new dependencies.**

---

## 1. Goal

Surface live listening TCP ports (background servers, dev servers, Noodlecup services, etc.) with their owning process/PID and a safe **Kill port** action in:
1. **Floating `WorkspaceOverviewPopover` → `Services` tab** (primary — right next to Pi View), plus a compact **Ports** metric in the `Overview` tab.
2. **Settings → Databases & Services → `ProcessesCard`** (reusing the exact same `ListeningPortsList` component — zero duplication!).

---

## 2. Backend (`@noodlecup/server`)

### 2.1 Pure Parsing & Scanner (`apps/server/src/runtime/port-killer.ts`)
Reuse the existing `port-killer.ts` module and `defaultRunCommand` / `parseProcStatusUid` / `parseSocketInodeTarget` helpers (zero duplication):

- Add type `ListeningPortRecord`:
  ```ts
  export interface ListeningPortRecord {
    port: number;
    bind: string;              // e.g. "127.0.0.1", "0.0.0.0", "::1", "*"
    protocol: "tcp" | "tcp6";
    pid: number | null;
    processName: string | null;
    isSelf: boolean;           // true when pid === process.pid (never kill Noodlecup server itself!)
    serviceId: string | null;  // matched managed service ID when known
    serviceName: string | null;
    url: string | null;        // "http://127.0.0.1:<port>" for loopback/wildcard ports
  }
  ```
- Add pure parser `parseSsListenPorts(text: string): ListeningPortRecord[]` (parses `ss -ltnp` lines for local `bind:port`, `tcp`/`tcp6`, `pid=`, and quoted process name `users:(("name",pid=123,...))`).
- Add `listListeningPorts(opts?: { selfPid?: number; runCommand?; readProc? })` method on `PortKiller` (or exported function):
  1. Primary: run `ss -ltnp` (safe `spawn`, no shell interpolation, 5s timeout).
  2. Fallback when `ss` returns empty or fails on Linux: parse `/proc/net/tcp` + `/proc/net/tcp6` (`0A` LISTEN rows) and map socket inodes to owned PIDs + `/proc/<pid>/comm` (honest `pid: null` / `processName: null` when unreadable — never fabricated!).
  3. Deduplicate by `(port, bind, pid)` and sort ascending by `port` (then `bind`).
  4. Never expose full command lines or env vars (prevents secret leakage!). Only `processName` (comm/binary name).
- Guard `killPort`: keep existing `confirm: true` + UID-ownership + safe-target checks intact; also explicitly refuse killing `process.pid` (`isSelf`) with a clear `400`/`409` error message.

### 2.2 Route (`apps/server/src/app.ts`)
- Add read-only **`GET /api/ports`**:
  - Calls `portKiller.listListeningPorts()`.
  - Enriches each entry with `serviceId` / `serviceName` by matching `repos.services.list()` / `serviceManager.list()` (where service `port === entry.port`, or `pid` matches a running service PID — inspect exact `ServiceInstanceRecord` shape before writing!).
  - Returns `{ ports: ListeningPortRecord[] }`.
- Zero SQL outside `packages/db/` (uses existing service manager list).

---

## 3. Frontend (`@noodlecup/console`)

### 3.1 API & Pure Helper
- **`apps/console/src/api.ts`**: Add `listPorts: () => optionalReq<ListeningPortsResult>("GET", "/api/ports")` (reusing existing `api.killPort(port)` calling `POST /api/services/kill-port` with `{ port, confirm: true }`).
- **`apps/console/src/lib/workspaceOverview.ts`**:
  - Add `ports: readonly ListeningPortRecord[] | null` to `WorkspaceOverviewSnapshot` (`null` in `EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT`).
  - Add `portsCount: number | null` (unique listening port count or total rows — document clearly: unique `port` numbers so IPv4+IPv6 dual-bind of `:4317` counts cleanly as 1 port!) to `WorkspaceOverviewSummary`.
  - Update `workspaceOverview.test.ts`.

### 3.2 Shared `ListeningPortsList` Component (`apps/console/src/components/ListeningPortsList.tsx`)
Reusable, compact, OKLCH-zinc-only component (zero hardcoded hex, zero native `<select>`, zero `window.confirm`):
- Props: `{ ports, loading?, error?, onKillPort, onOpenUrl?, compact? }`.
- Renders each port row with:
  - `:port` (monospace, tabular-nums) + subtle `bind` badge (`127.0.0.1` / `0.0.0.0` / `::1`)
  - Process name + `PID` (or `—` when `null`)
  - Matched managed service badge when `serviceName` is present
  - Optional **"Open"** icon button (`ExternalLink` / `Globe`) when `url` is present and `onOpenUrl` is passed (opens in right-panel Browser tab!)
  - **"Kill"** button with **inline two-click confirm** (`"Kill"` → `"Confirm?"`, auto-resets after `4_000 ms`, disabled with tooltip `"Noodlecup server"` when `isSelf === true`!).
- Honest empty/unavailable states (`"Ports unavailable on this host"` when `ports === null`, `"No listening TCP ports found"` when `[]`).

### 3.3 Integration
- **`apps/console/src/components/WorkspaceOverviewPopover.tsx`**:
  - Add `api.listPorts()` to the `Promise.allSettled` fetch in `fetchSnapshot`.
  - Show **Ports** count inside the `Overview` tab (clicking switches to `Services` tab).
  - Render `<ListeningPortsList compact ... />` inside the **`Services`** tab alongside Managed Services & Processes.
  - Wire `onOpenUrl` from `Timeline.tsx` (already receives `onOpenUrl`!).
  - Refresh snapshot immediately after killing a port.
- **`apps/console/src/components/settings/ProcessesCard.tsx`**:
  - Fetch `api.listPorts()` alongside `api.listProcesses()` and render `<ListeningPortsList ... />` beneath the processes list (reusing the exact same component!).

---

## 4. Verification Plan
1. Unit tests:
   - `apps/server/src/runtime/port-killer.test.ts` (new or existing — check first!): `parseSsListenPorts` (IPv4, IPv6, wildcard, dual-bind dedupe, process names, missing `pid=`), `listListeningPorts` fallback to `/proc/net/tcp` mock, `isSelf` flag, refusing to kill `selfPid`.
   - `apps/server/src/server.test.ts`: `GET /api/ports` returns `{ ports: [...] }` cleanly.
   - `apps/console/src/lib/workspaceOverview.test.ts`: `portsCount` counts unique ports and stays `null` when unavailable.
2. Full checks:
   - `pnpm -r build`
   - `pnpm -r typecheck`
   - Targeted Vitest runs across server & console.
3. Grep changed/new console files for `#[0-9a-fA-F]{3,8}`, `<select`, `window.confirm` → 0 matches.
