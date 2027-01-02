# OpenCode OAuth Account Label Blueprint

**Status:** Active  
**Scope:** `@noodlecup/bridges` (`opencode/index.ts`, `bridges.test.ts`)  
**No DB migrations, server changes, or UI changes required** (`profiles.accountLabel` is already persisted by `POST /api/profiles/:id/discover` and rendered in Settings → Providers).

---

## 1. Root Cause (Verified Live)

`opencode --standalone auth list --format json` returns structured account labels inside `connections[]`:

```json
[
  {
    "id": "opencode",
    "name": "OpenCode",
    "connections": [
      {
        "type": "credential",
        "id": "cred_...",
        "label": "user@example.com",
        "method": "oauth"
      }
    ]
  }
]
```

Previously, `OpencodeBridge.discover()` only pushed `e.name` (`"OpenCode"`), discarding `connections[].label`.

---

## 2. Design

Add a pure helper `extractOpencodeConnectionLabel(entry)` in `packages/bridges/src/opencode/index.ts`:
- Reads `entry.connections` (array of objects).
- Prefers the first trimmed non-empty `label` where `method === "oauth"` (case-insensitive).
- Otherwise returns the first trimmed non-empty `label` that does not look like a secret token (reject values matching `/^(sk-|nvapi-|gh[pousr]_|xox[baprs]-|bearer\s)/i`).
- Falls back to `entry.name` if no safe label is present.
- `OpencodeBridge.discover()` tracks `{ name, label }` per entry and sets `accountLabel` from the first non-rejected working connection's `label` (preserving `connectedNames` matching on `name.toLowerCase()` AND `id.toLowerCase()`).

---

## 3. Verification Plan
- Unit test in `packages/bridges/src/bridges.test.ts`: verifies `OpencodeBridge.discover()` surfaces the OAuth `connections[].label` email as `accountLabel`, falls back to `entry.name` when absent, and ignores secret-shaped labels.
- `pnpm --filter @noodlecup/bridges build && pnpm --filter @noodlecup/bridges typecheck && pnpm exec vitest run packages/bridges/src/bridges.test.ts`.
- Commit, push to `origin/main`, repack & restart `@noodlecupdesktop`, and run live `POST /api/profiles/:id/discover` on `opencodeUae` to confirm `accountLabel` updates to the real OAuth email.
