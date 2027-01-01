# @noodlecup/mobile-core

Pure, React-free, DOM-free shared logic for Noodlecup Mobile (Phase 3).

Consolidates the console pure helpers so the console and the mobile companion
share one source of truth:

- `quota.ts` — accumulated limits (`computeAccumulatedLimits`), `parseQuota`
  (moved out of console `api.ts`), tone/countdown helpers, privacy masking.
- `notes.ts` — filtering/sorting/labels/checklists/draft diffing (moved verbatim).
- `threads.ts` — inbox grouping (from console `mobile.ts`), unread, subagent forest.
- `themes.ts` — theme catalog metadata (moved verbatim from `themeRegistry.ts`).
- `tts.ts` — speech chunking + engine resolution (storage I/O not moved).
- `diagnostics.ts` — redacted diagnostics formatting.

**Follow-up (post-merge, sequenced after the parallel console agent):** add
console re-export shims in `apps/console/src/lib/{quotaSummary,notes,mobile,themeRegistry,ttsPlayer}.ts`
re-exporting from this package, and delete the extracted copies there. This
phase intentionally touches zero `apps/console/**` files (strict ownership).
