/**
 * Versioned per-thread composer draft persistence (blueprint §4.1.1).
 *
 * One JSON map lives under `localStorage["noodlecup:composer-drafts"]`, keyed
 * by thread id plus the special `"__new__"` key for the fresh start page.
 * Every read/write is defensive: corrupt JSON, quota errors, disabled
 * storage, and oversized drafts degrade to empty/no-ops instead of throwing.
 */

export const DRAFT_STORE_KEY = "noodlecup:composer-drafts";
/** Key for the draft of the not-yet-created thread on the start page. */
export const NEW_THREAD_DRAFT_KEY = "__new__";

/** Current schema version; bumping it discards drafts written by older builds. */
export const DRAFT_STORE_VERSION = 1;

/** Per-draft cap: beyond this the entry is dropped on write (never truncates silently). */
export const MAX_DRAFT_CHARS = 64 * 1024;
/** Cap on stored thread entries; oldest-by-savedAt entries are evicted first. */
export const MAX_DRAFT_ENTRIES = 50;

export interface ComposerDraft {
  text: string;
  /** Unix ms when the draft was last saved. */
  savedAt: number;
}

export type DraftMap = Record<string, ComposerDraft>;

interface DraftStoreFile {
  version: number;
  drafts: DraftMap;
}

function emptyFile(): DraftStoreFile {
  return { version: DRAFT_STORE_VERSION, drafts: {} };
}

function readRaw(): DraftStoreFile {
  try {
    const raw = localStorage.getItem(DRAFT_STORE_KEY);
    if (!raw) return emptyFile();
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object") return emptyFile();
    const file = parsed as Partial<DraftStoreFile>;
    if (file.version !== DRAFT_STORE_VERSION) return emptyFile();
    if (file.drafts === null || typeof file.drafts !== "object" || Array.isArray(file.drafts)) return emptyFile();
    // Keep only well-formed entries.
    const drafts: DraftMap = {};
    for (const [key, value] of Object.entries(file.drafts)) {
      if (
        value !== null &&
        typeof value === "object" &&
        typeof value.text === "string" &&
        typeof value.savedAt === "number"
      ) {
        drafts[key] = { text: value.text, savedAt: value.savedAt };
      }
    }
    return { version: DRAFT_STORE_VERSION, drafts };
  } catch {
    return emptyFile();
  }
}

function writeRaw(file: DraftStoreFile): boolean {
  try {
    localStorage.setItem(DRAFT_STORE_KEY, JSON.stringify(file));
    return true;
  } catch {
    // Quota / disabled storage: drafts are best-effort, never crash.
    return false;
  }
}

/** Load the draft for one thread (`NEW_THREAD_DRAFT_KEY` for the start page); `null` when absent. */
export function loadDraft(threadKey: string): ComposerDraft | null {
  const draft = readRaw().drafts[threadKey];
  return draft ? { text: draft.text, savedAt: draft.savedAt } : null;
}

/** Load every stored draft (defensive copy). */
export function loadAllDrafts(): DraftMap {
  const drafts = readRaw().drafts;
  const copy: DraftMap = {};
  for (const [key, value] of Object.entries(drafts)) copy[key] = { text: value.text, savedAt: value.savedAt };
  return copy;
}

/**
 * Save one thread's draft. Empty/whitespace-only text clears the entry;
 * over-cap text is rejected (the composer keeps showing it in memory).
 * Returns false when the write was skipped.
 */
export function saveDraft(threadKey: string, text: string): boolean {
  if (threadKey.length === 0) return false;
  const file = readRaw();
  if (text.trim().length === 0) {
    if (!(threadKey in file.drafts)) return false;
    delete file.drafts[threadKey];
    return writeRaw(file);
  }
  if (text.length > MAX_DRAFT_CHARS) return false;
  file.drafts[threadKey] = { text, savedAt: Date.now() };
  // Evict the oldest entries beyond the cap so one long session cannot
  // grow the map without bound.
  const keys = Object.keys(file.drafts);
  if (keys.length > MAX_DRAFT_ENTRIES) {
    const sorted = keys.sort((a, b) => {
      const av = file.drafts[a];
      const bv = file.drafts[b];
      return (av?.savedAt ?? 0) - (bv?.savedAt ?? 0);
    });
    for (const key of sorted.slice(0, keys.length - MAX_DRAFT_ENTRIES)) delete file.drafts[key];
  }
  return writeRaw(file);
}

/** Clear one thread's draft (called on send and on explicit discard). */
export function clearDraft(threadKey: string): void {
  const file = readRaw();
  if (!(threadKey in file.drafts)) return;
  delete file.drafts[threadKey];
  writeRaw(file);
}

/** Clear every stored draft (used by tests and a future "clear drafts" action). */
export function clearAllDrafts(): void {
  writeRaw(emptyFile());
}