# Steer-While-Streaming Fix Blueprint

**Status:** active · **Date:** 2026-12-28 · **Supersedes:** §4.1.2/§4.2.2 queue mechanics of `docs/archive/chat-ui-upgrades-master-blueprint.md` (behavior fix only, no UI redesign)

## Problem

Queued/mid-turn messages surface pi's raw RPC rejection in the thread timeline:

> Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.

### Root cause (two cooperating bugs)

1. **Pi bridge sends prompts without `streamingBehavior`.** Per pi's RPC contract
   (`docs/rpc-commands.md`), a `prompt` command accepted while the agent is streaming
   *must* carry `streamingBehavior` or pi rejects it. `PiSession.sendMessage`
   (`packages/bridges/src/pi/index.ts`) always sends `{"type":"prompt"}` bare, so any
   send that lands mid-turn errors. The bridge maps that error response to an `error`
   event, which the SessionManager persists to the timeline.

2. **Double-flush race for console-queued messages.** `handleQueueMessage` stores the
   draft in the console's local queue *and* syncs it to the server queue
   (`POST /api/threads/:id/queue`). On turn end, **both** flushers fire for the same
   item:
   - server `drainQueue` (from `afterTurnHandler`) — fires server-side immediately after
     the thread is patched to `idle`;
   - the console's running→idle effect in `App.tsx` — fires on the status broadcast.

   The server flush wins the race and starts a run; the console's duplicate send arrives
   mid-stream → pi rejects it with the error above. (The console also re-enqueues the
   item on failure, causing a second delivery later. "Send now" has the same issue: the
   item stays in the server queue and is re-flushed by `drainQueue` after the turn.)

   `mergeServerQueue` exists for console↔server queue alignment but was never wired to
   `queue_updated` broadcasts, so the two queues were never reconciled.

### Why not just pass `streamingBehavior: "followUp"`

Product decision (2026-12-28): **input that arrives while a thread is processing is
steered into the running turn; the follow-up mode is removed.** Pi's `followUp` waits
until the agent fully stops; Noodlecup's queue UX ("sends automatically when the current
turn ends" + mid-turn steering) matches `steer` semantics. `followUp` is never sent.

## Fix

### A. Pi bridge — `packages/bridges/src/pi/index.ts`

1. `sendMessage` always includes `streamingBehavior: "steer"` on the prompt RPC.
   Pi ignores it when idle (starts a normal run) and queues the message as steering
   when streaming — one command, both states, no error path. Never `followUp`.
2. Replace the single `turnResolve` with a set of turn resolvers. A steer sent while a
   run is in flight must not orphan the first sender's promise (which would leave the
   thread stuck in `running`); all concurrent senders resolve on the same `agent_end`
   (also on process close, error response, and cancel).
3. Track a `streaming` flag (`agent_start` → true, `agent_end`/close → false). The
   assistant text accumulator is reset **only when a new run starts** — a steered
   message must not wipe text already streamed in the current run (the final
   `assistant_message` is emitted once per `agent_end`).

### B. Console — `apps/console/src/App.tsx`

Remove the best-effort server sync (`api.enqueueMessage`) from `handleQueueMessage`.
The local queue is the documented source of truth for user-typed queued messages; the
server queue remains for system-produced items (subagent notices), which `drainQueue`
continues to flush with `skipUserMessage`. This removes the double-flush race at its
source with no new coordination protocol.

**Trade-off (accepted):** user-queued messages no longer survive a page reload. The
prior "persistence" *was* the bug (duplicate flush + error event). If cross-reload
persistence is wanted later, the correct design is server-owned flushing: console
renders `GET /queue` + `queue_updated` (via `mergeServerQueue`) and the local
auto-flush effect is dropped.

### Out of scope

- Other harness bridges (opencode/ACP/antigravity): the error is pi-specific; their
  prompt paths do not expose a mid-run rejection contract today.
- Queue UI redesign; `MessageQueueBar` copy stays accurate ("sends automatically when
  the current turn ends").

## Tests

- `packages/bridges/src/bridges.test.ts` (fake pi RPC server):
  - a second `sendMessage` while the first run is in flight is emitted with
    `streamingBehavior: "steer"`, produces **no error event**, and both callers resolve
    on the single `agent_end`;
  - assistant text streamed before and after the steer is preserved in the final
    `assistant_message` (accumulator not reset mid-run).
- `pnpm -r typecheck`, `pnpm test` (bridges, server, console suites).