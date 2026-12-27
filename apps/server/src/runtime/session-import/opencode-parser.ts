import type { ImportedMessage, ParsedExternalSession } from "./types.js";
import {
  readOpencodeSessionMessages,
  scanOpencodeSessions,
  type ExternalSessionMeta,
} from "@noodlecup/db";

/**
 * OpenCode source adapter (blueprint §1.2 / §4). ALL SQLite access goes
 * through the read-only reader in `packages/db` (AGENTS.md Rule 2) — this
 * module only normalizes its results. The OpenCode DB is never opened for
 * writing here or anywhere else in this feature.
 */

/** Scan OpenCode sessions (newest first). Missing/mismatched DB → []. */
export function scanOpencode(dbPath: string, limit: number): ExternalSessionMeta[] {
  return scanOpencodeSessions(dbPath, { limit });
}

/**
 * Load one OpenCode session's turns and normalize them for import.
 * Session-level usage (cost/tokens) is attached to the LAST assistant turn
 * that lacks per-message usage, so aggregate numbers are never duplicated.
 */
export function loadOpencodeSession(dbPath: string, sessionId: string): ParsedExternalSession {
  const meta = scanOpencodeSessions(dbPath, { limit: 2000 }).find((s) => s.id === sessionId) ?? null;
  const turns = readOpencodeSessionMessages(dbPath, sessionId);
  const messages: ImportedMessage[] = turns.map((t) => ({
    role: t.role,
    text: t.text,
    createdAt: t.createdAt,
    model: t.model,
    usage:
      t.inputTokens !== null || t.outputTokens !== null || t.costUsd !== null ||
      t.reasoningTokens !== null || t.cacheReadTokens !== null || t.cacheWriteTokens !== null
        ? {
            inputTokens: t.inputTokens,
            outputTokens: t.outputTokens,
            reasoningTokens: t.reasoningTokens,
            cacheReadTokens: t.cacheReadTokens,
            cacheWriteTokens: t.cacheWriteTokens,
            costUsd: t.costUsd,
          }
        : null,
    ...(t.tools.length > 0 ? { tools: t.tools.map((tool) => ({ id: tool.id, name: tool.name })) } : {}),
  }));
  return {
    id: sessionId,
    title: meta?.title ?? null,
    subtitle: meta?.directory ?? null,
    model: meta?.model ?? null,
    createdAt: meta?.createdAt ?? null,
    updatedAt: meta?.updatedAt ?? null,
    messages,
  };
}
