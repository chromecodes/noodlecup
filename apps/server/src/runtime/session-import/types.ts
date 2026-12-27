/**
 * Old Session Importer — shared types (docs/session-import-blueprint.md §4/§5).
 * Pure types only; no I/O here.
 */

import type { NormalizedEvent } from "@noodlecup/domain";

export type ImportSource = "pi" | "opencode" | "antigravity" | "bb" | "t3";

export const IMPORT_SOURCES: readonly ImportSource[] = ["pi", "opencode", "antigravity", "bb", "t3"] as const;

export function isImportSource(value: unknown): value is ImportSource {
  return value === "pi" || value === "opencode" || value === "antigravity" || value === "bb" || value === "t3";
}

/** Deterministic dedupe key stored in `threads.import_key` (and legacy `harness_session_id`). */
export function importKey(source: ImportSource, externalId: string): string {
  return `import:${source}:${externalId}`;
}

/** Child/subagent thread reference previewed before recursive import. */
export interface DiscoveredChildSummary {
  id: string;
  parentId: string;
  title: string | null;
  model: string | null;
  status: string | null;
  depth: number;
}

/** A session discovered on disk, ready for preview in the Settings UI. */
export interface DiscoveredSession {
  source: ImportSource;
  id: string;
  title: string;
  /** Honest secondary line: source cwd/directory or null. */
  subtitle: string | null;
  model: string | null;
  /** Epoch ms from the real source; null when absent (never fabricated). */
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  /** Total recursive descendant subagent/child threads (0 when flat). */
  subagentCount: number;
  alreadyImported: boolean;
}

/** One normalized conversation turn produced by a source parser. */
export interface ImportedMessage {
  role: "user" | "assistant";
  text: string;
  /** Assistant thinking text, when the source preserved it. */
  thinking?: string;
  /** Tool calls/results attached to this message (summaries only). */
  tools?: ImportedToolCall[];
  /** Epoch ms from the source; null when absent. */
  createdAt: number | null;
  model?: string | null;
  /** Real per-message usage; every missing field stays null (Rule 5). */
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
    /** Real reasoning/cache tokens when the source reports them (else null). */
    reasoningTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
    costUsd: number | null;
  } | null;
}

export interface ImportedToolCall {
  id: string;
  name: string;
  /** Result output text when the source recorded one (redacted on import). */
  output?: string;
  isError?: boolean;
  /** Full tool input/arguments preserved when the source recorded one. */
  input?: unknown;
  /** Explicit error text from the source when recorded. */
  error?: string;
}

/** One chronological normalized event parsed from an external source. */
export interface ParsedEvent {
  event: NormalizedEvent;
  createdAt: number | null;
}

/** Full parse result of one external session file/store row. */
export interface ParsedExternalSession {
  id: string;
  title: string | null;
  subtitle: string | null;
  model: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messages: ImportedMessage[];
  /** Lossless chronological event stream (preferred by the importer when present). */
  events?: ParsedEvent[];
}

/** Per-source availability report for the scan endpoint. */
export interface SourceScanStatus {
  available: boolean;
  /** Allowlisted root the scanner looked at (null when not found). */
  root: string | null;
  sessionCount: number;
  /** True when the scanner hit the requested limit and more sessions exist. */
  truncated?: boolean;
  error: string | null;
}

export interface SessionScanResult {
  sources: Record<ImportSource, SourceScanStatus>;
  sessions: DiscoveredSession[];
}

/** One redacted transcript snippet returned by the read-only preview endpoint. */
export interface SessionPreviewMessage {
  role: "user" | "assistant";
  text: string;
  createdAt: number | null;
  toolCount: number;
  truncated: boolean;
}

/** Metadata + redacted transcript preview for one local external session. */
export interface SessionPreviewResult {
  source: ImportSource;
  id: string;
  title: string;
  subtitle: string | null;
  model: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  alreadyImported: boolean;
  messages: SessionPreviewMessage[];
  truncatedMessages: boolean;
  /** Child/subagent threads discovered recursively for `bb` / `t3` roots. */
  children: DiscoveredChildSummary[];
}

export interface ImportItemInput {
  source: ImportSource;
  id: string;
}

export interface ImportOutcome {
  imported: number;
  skippedAlreadyImported: number;
  backfilledSubagents: number;
  /** Existing imported threads whose persisted history differed and was re-synced. */
  repairedImports: number;
  /** Fresh imported events written during repairs. */
  repairedEvents: number;
  failed: number;
  threadIds: string[];
  subagentThreadIds: string[];
  /** Honest per-item failure reasons (no message bodies ever). */
  failures: Array<{ source: ImportSource; id: string; reason: string }>;
}

/** Injectable source roots (tests + future configuration); defaults to host paths. */
export interface SessionImportRoots {
  piSessionsDir: string;
  opencodeDbPath: string;
  /** Antigravity brain roots scanned for `<uuid>/.system_generated/logs/transcript.jsonl`. */
  antigravityBrainDirs: string[];
  /** `bb` SQLite store (`~/.bb/bb.db`, strictly read-only). */
  bbDbPath?: string;
  /** T3 Code SQLite store (`~/.t3/userdata/statev2.sqlite`, strictly read-only). */
  t3DbPath?: string;
}
