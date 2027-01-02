# Noodlecup Mobile — Sync Storm, Lazy Pagination & Desktop Visual Parity Blueprint

**Base commit:** `main` @ `d03d05b`
**Scope:** Eliminate the live `RPC timeout` / `Relay rate limit exceeded` failures when opening old threads (verified live via `/tmp/nord-now.png` and `:4317`), enable reading arbitrarily long old threads via `?lazy=1` pagination, prevent silent `frame_too_large` drops on `rpc-res`, and tighten `ThreadTimeline` / `MobileComposer` spacing to match Noodlecup desktop.

## 1. Verified Live Root Causes

1. **`relay-bridge.ts:1320-1326` blasts up to 1,000 individual WS frames on `sync`:**
   - When opening an old thread (e.g., `30ee72f5` with 1,900+ events), `ThreadDetailView.tsx` called `subscribeThread(threadId)` with `sinceSeq = 0` concurrently with `GET /events?afterSeq=0&limit=200`.
   - `handleSync()` looped `for (const record of events)` sending up to 1,000 separate encrypted WS frames in a burst — immediately tripping Cloudflare Relay's `rate_limited` (`lastError: "Relay rate limit exceeded"`), blocking `sendChain`, and causing `RPC timeout: GET /api/threads/30ee72f5-.../events?afterSeq=0&limit=200`.
2. **`ThreadDetailView.tsx` loaded oldest 200 events instead of `?lazy=1` tail:**
   - On `:4317`, `17 / 48` threads exceed `120 KiB` raw in their first 200 events (max `721 KiB`, `2.7×` over `MAX_FRAME_BYTES = 262_144`).
   - `afterSeq=0&limit=200` both missed the latest ~1,700 events on `30ee72f5` and risked exceeding `MAX_FRAME_BYTES` after bucket padding + base64url encoding.
3. **No oversized `rpc-res` guard in `relay-bridge.ts:1256`:**
   - Responses > ~180 KiB raw exceed `MAX_FRAME_BYTES` after base64url encoding and are dropped by the relay, leaving the phone hanging until the 30s RPC timeout.
4. **Visual density mismatch vs desktop (`MessageActionBar` & `MobileComposer`):**
   - Verified in `/tmp/nord-now.png`: action bar icons (`36px` thick bordered boxes) and composer chrome (`+`, model pill, send circle) were oversized relative to desktop `MessageActionBar.tsx` (`28px` quiet hairline icons) and `Composer.tsx` (`h-8 w-8 rounded-xl`), and the thread text was larger than desktop's crisp `14px`.

## 2. Changes

| File | Change |
|---|---|
| `apps/server/src/runtime/relay-bridge.ts` | (a) In `handleSync`: if `sinceSeq <= 0`, skip event replay and send `sync-complete` only (client fetches tail via `?lazy=1`). If `sinceSeq > 0`, send `resync-required` when `events.length > 100` (or `latest - sinceSeq > 100`); otherwise coalesce replay into `event-batch` frames capped at `<= 64 KiB` raw JSON. (b) In `handleRpcRequest`: guard serialized `rpc-res` size against `MAX_RPC_RESPONSE_BYTES = 180_000`; return honest HTTP `413` JSON error instead of sending a doomed oversized frame. |
| `apps/server/src/runtime/relay-bridge.test.ts` | Add tests verifying: `sinceSeq: 0` emits only `sync-complete` (no replay storm), `sinceSeq > 0` batches into `event-batch` (or `resync-required` when >100 missing), and oversized `rpc-res` returns `413`. |
| `apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx` | Switch initial load to `GET /api/threads/:id/events?lazy=1&maxResponses=5&maxBytes=65536&maxEvents=100`. Parse `{ events, hasMore, oldestSeq }`. Add `"Load earlier messages"` button when `hasMore && oldestSeq !== null` (preserving scroll position). Only call `subscribeThread(threadId)` **after** the initial tail finishes loading and `client.noteSeq(threadId, maxSeq)` runs. Use `lazy=1` on `resync-required` fallback too. Add crisp header hairline separator and subtle model/project subtitle. |
| `apps/noodlecup-mobile/src/components/ThreadTimeline.tsx` | Match desktop `MessageActionBar` (`28px` quiet hairline icon buttons, tighter gap/stars) and `14px` crisp typography on user bubble and assistant markdown (`lineHeight: 1.55`). |
| `apps/noodlecup-mobile/src/components/MobileComposer.tsx` | Tighten card padding and controls to match desktop `Composer.tsx` (`32px` rounded-xl `+` and `ArrowUp`/`Stop`/`Queue` buttons, quiet inline model pill, `14px` textarea text). |

## 3. Non-Goals & Rollout

- Do NOT modify `apps/relay/` or `packages/relay-protocol/`.
- Because `apps/server/src/runtime/relay-bridge.ts` changes, after clean-push gate + push + desktop repack, **restart the running desktop app** cleanly (with `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS`) and reinstall `app.noodlecup.companion` on OnePlus Nord (`transport_id: 48`), then verify via fresh live `GET /api/relay/status` + fresh screenshot `/tmp/nord-after.png`.
