import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { NormalizedEvent } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { redactSecrets } from "../../security/redact.js";
import { loadOpencodeSession, scanOpencode } from "./opencode-parser.js";
import { discoverAntigravityTranscripts, parseAntigravityTranscriptFile } from "./antigravity-parser.js";
import { discoverPiSessionFiles, parsePiSessionFile } from "./pi-parser.js";
import {
  importKey,
  type DiscoveredSession,
  type ImportItemInput,
  type ImportOutcome,
  type ImportSource,
  type ImportedMessage,
  type ParsedExternalSession,
  type SessionImportRoots,
  type SessionPreviewMessage,
  type SessionPreviewResult,
  type SessionScanResult,
  type SourceScanStatus,
} from "./types.js";

/**
 * Old Session Importer orchestrator (docs/session-import-blueprint.md §4/§5).
 *
 * Safety invariants enforced here:
 * - Source roots are the only places sessions are resolved from; HTTP
 *   callers pass `{ source, id }` and the id is re-matched against a fresh
 *   discovery inside the allowlisted roots (path containment, §3.5).
 * - All external stores are opened read-only (readers live in the parsers /
 *   `packages/db`).
 * - Every imported text passes through `redactSecrets` before persistence.
 * - Usage events are emitted only with real source numbers (Rule 5).
 */

const IMPORT_ACTOR = "local-user";

/** Default allowlisted roots on this host (overridable for tests). */
export function defaultSessionImportRoots(): SessionImportRoots {
  const home = homedir();
  const providerRoot = join(home, ".t3", "userdata", "providers", "antigravity");
  const antigravityBrainDirs: string[] = [join(home, ".gemini", "antigravity", "brain")];
  try {
    for (const entry of readdirSync(providerRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const acpBrain = join(providerRoot, entry.name, "antigravity-acp", "brain");
      if (existsSync(acpBrain)) antigravityBrainDirs.push(acpBrain);
    }
  } catch {
    /* provider root absent → only the default brain root */
  }
  return {
    piSessionsDir: join(home, ".pi", "agent", "sessions"),
    opencodeDbPath: join(home, ".local", "share", "opencode", "opencode.db"),
    antigravityBrainDirs,
  };
}

function statusFor(
  root: string | null,
  available: boolean,
  count: number,
  error: string | null,
  truncated = false,
): SourceScanStatus {
  return { available, root, sessionCount: count, truncated, error };
}

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const rootDir = resolve(rootPath);
  const resolved = resolve(candidatePath);
  return resolved === rootDir || resolved.startsWith(rootDir + sep);
}

function truncateTitle(text: string, max = 90): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

/** Fallback title when the source carries none. */
function fallbackTitle(source: ImportSource, parsed: ParsedExternalSession): string {
  const firstUser = parsed.messages.find((m) => m.role === "user" && m.text.trim().length > 0);
  if (firstUser) return truncateTitle(firstUser.text);
  if (parsed.title) return truncateTitle(parsed.title);
  return `${source} session ${parsed.id.slice(0, 8)}`;
}

/** Parse + normalize one discovered session for the chosen source. */
function loadParsed(source: ImportSource, item: ImportItemInput, roots: SessionImportRoots): ParsedExternalSession | null {
  if (source === "pi") {
    const { files } = discoverPiSessionFiles(roots.piSessionsDir, { limit: 2000 });
    const match = files.find((f) => f.id === item.id);
    if (!match) return null;
    // Containment: the resolved path must stay inside the allowlisted root.
    if (!isWithinRoot(roots.piSessionsDir, match.path)) return null;
    return parsePiSessionFile(resolve(match.path));
  }
  if (source === "opencode") {
    const metas = scanOpencode(roots.opencodeDbPath, 2000);
    if (!metas.some((m) => m.id === item.id)) return null;
    return loadOpencodeSession(roots.opencodeDbPath, item.id);
  }
  const { files } = discoverAntigravityTranscripts(roots.antigravityBrainDirs, { limit: 2000 });
  const match = files.find((f) => f.id === item.id);
  if (!match) return null;
  if (!roots.antigravityBrainDirs.some((dir) => isWithinRoot(dir, match.path))) return null;
  return parseAntigravityTranscriptFile(resolve(match.path), match.id);
}

/**
 * Read-only, redacted metadata & snippet preview for one discovered session.
 * Returns `null` when `{ source, id }` is not found inside allowlisted roots.
 */
export function previewLocalSession(input: {
  repos: Repositories;
  source: ImportSource;
  id: string;
  roots?: SessionImportRoots;
  maxMessages?: number;
  maxChars?: number;
}): SessionPreviewResult | null {
  const roots = input.roots ?? defaultSessionImportRoots();
  const maxMessages = Math.max(1, Math.min(50, input.maxMessages ?? 16));
  const maxChars = Math.max(60, Math.min(2000, input.maxChars ?? 420));
  const parsed = loadParsed(input.source, { source: input.source, id: input.id }, roots);
  if (!parsed) return null;
  const resolvedId = parsed.id || input.id;
  const alreadyImported = input.repos.threads.findByHarnessSessionId(importKey(input.source, resolvedId)) !== null;
  const messages: SessionPreviewMessage[] = parsed.messages.slice(0, maxMessages).map((msg) => {
    const redacted = redactSecrets(msg.text ?? "").trim();
    const truncated = redacted.length > maxChars;
    return {
      role: msg.role,
      text: truncated ? `${redacted.slice(0, maxChars - 1)}…` : redacted,
      createdAt: msg.createdAt,
      toolCount: msg.tools?.length ?? 0,
      truncated,
    };
  });
  return {
    source: input.source,
    id: resolvedId,
    title: fallbackTitle(input.source, parsed),
    subtitle: parsed.subtitle,
    model: parsed.model,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    messageCount: parsed.messages.length,
    alreadyImported,
    messages,
    truncatedMessages: parsed.messages.length > maxMessages,
  };
}

/** Scan all (or selected) sources; never throws for missing directories. */
export function scanLocalSessions(input: {
  repos: Repositories;
  source?: ImportSource | "all";
  limit?: number;
  roots?: SessionImportRoots;
}): SessionScanResult {
  const roots = input.roots ?? defaultSessionImportRoots();
  const limit = Math.max(1, input.limit ?? 200);
  const wanted: ImportSource[] = input.source && input.source !== "all" ? [input.source] : ["pi", "opencode", "antigravity"];
  const sources = {} as Record<ImportSource, SourceScanStatus>;
  for (const s of ["pi", "opencode", "antigravity"] as const) {
    if (!wanted.includes(s)) sources[s] = { available: false, root: null, sessionCount: 0, error: null };
  }
  const sessions: DiscoveredSession[] = [];

  const markImported = (list: DiscoveredSession[]): void => {
    for (const s of list) {
      const found = input.repos.threads.findByHarnessSessionId(importKey(s.source, s.id));
      s.alreadyImported = found !== null;
    }
  };

  if (wanted.includes("pi")) {
    const { files, error } = discoverPiSessionFiles(roots.piSessionsDir, { limit: limit + 1 });
    const truncated = files.length > limit;
    const bounded = truncated ? files.slice(0, limit) : files;
    const list: DiscoveredSession[] = [];
    for (const f of bounded) {
      const parsed = parsePiSessionFile(f.path);
      const id = parsed.id || f.id;
      list.push({
        source: "pi",
        id,
        title: fallbackTitle("pi", parsed),
        subtitle: parsed.subtitle,
        model: parsed.model,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        messageCount: parsed.messages.length,
        alreadyImported: false,
      });
    }
    markImported(list);
    sessions.push(...list);
    const piRootExists = existsSync(roots.piSessionsDir);
    sources.pi = statusFor(piRootExists ? roots.piSessionsDir : null, piRootExists, list.length, error, truncated);
  }

  if (wanted.includes("opencode")) {
    const dbExists = existsSync(roots.opencodeDbPath);
    const metas = dbExists ? scanOpencode(roots.opencodeDbPath, limit + 1) : [];
    const truncated = metas.length > limit;
    const bounded = truncated ? metas.slice(0, limit) : metas;
    const list: DiscoveredSession[] = bounded.map((m) => ({
      source: "opencode" as const,
      id: m.id,
      title: m.title ? truncateTitle(m.title) : `OpenCode session ${m.id.slice(0, 8)}`,
      subtitle: m.directory,
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      messageCount: m.messageCount,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.opencode = statusFor(dbExists ? roots.opencodeDbPath : null, dbExists, list.length, null, truncated);
  }

  if (wanted.includes("antigravity")) {
    const { files, error } = discoverAntigravityTranscripts(roots.antigravityBrainDirs, { limit: limit + 1 });
    const truncated = files.length > limit;
    const bounded = truncated ? files.slice(0, limit) : files;
    const list: DiscoveredSession[] = [];
    for (const f of bounded) {
      const parsed = parseAntigravityTranscriptFile(f.path, f.id);
      list.push({
        source: "antigravity",
        id: f.id,
        title: fallbackTitle("antigravity", parsed),
        subtitle: null,
        model: parsed.model,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        messageCount: parsed.messages.length,
        alreadyImported: false,
      });
    }
    markImported(list);
    sessions.push(...list);
    const anyRoot = roots.antigravityBrainDirs.find((d) => existsSync(d)) ?? null;
    sources.antigravity = statusFor(anyRoot, anyRoot !== null, list.length, error, truncated);
  }

  sessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { sources, sessions };
}

/** Redact every text surface of a parsed message (Rule 5 / blueprint §3.3). */
function redactMessage(msg: ImportedMessage): ImportedMessage {
  return {
    ...msg,
    text: redactSecrets(msg.text),
    ...(msg.thinking !== undefined ? { thinking: redactSecrets(msg.thinking) } : {}),
    ...(msg.tools !== undefined
      ? {
          tools: msg.tools.map((t) => ({
            ...t,
            ...(t.output !== undefined ? { output: redactSecrets(t.output) } : {}),
          })),
        }
      : {}),
  };
}

/** Map one imported message to persisted NormalizedEvents (blueprint §5). */
function messagesToEvents(msg: ImportedMessage): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  const redacted = redactMessage(msg);
  if (redacted.thinking && redacted.thinking.trim().length > 0) {
    events.push({ type: "thinking", text: redacted.thinking });
  }
  if (redacted.text.trim().length > 0) {
    events.push(
      redacted.role === "user"
        ? { type: "user_message", text: redacted.text }
        : { type: "assistant_message", text: redacted.text },
    );
  }
  for (const tool of redacted.tools ?? []) {
    events.push({ type: "tool_call", toolCallId: tool.id, name: tool.name });
    events.push({
      type: "tool_result",
      toolCallId: tool.id,
      name: tool.name,
      ...(tool.output !== undefined ? { output: tool.output } : {}),
      ...(tool.isError ? { error: "tool reported an error", isError: true } : {}),
    });
  }
  const usage = redacted.usage;
  if (
    usage &&
    (usage.inputTokens !== null || usage.outputTokens !== null || usage.costUsd !== null ||
      (usage.reasoningTokens !== null && usage.reasoningTokens !== undefined) ||
      (usage.cacheReadTokens !== null && usage.cacheReadTokens !== undefined) ||
      (usage.cacheWriteTokens !== null && usage.cacheWriteTokens !== undefined))
  ) {
    // Honest usage: only fields the source actually reported are present.
    events.push({
      type: "usage",
      ...(usage.inputTokens !== null ? { inputTokens: usage.inputTokens } : {}),
      ...(usage.outputTokens !== null ? { outputTokens: usage.outputTokens } : {}),
      ...(usage.reasoningTokens !== null && usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
      ...(usage.cacheReadTokens !== null && usage.cacheReadTokens !== undefined ? { cacheReadTokens: usage.cacheReadTokens } : {}),
      ...(usage.cacheWriteTokens !== null && usage.cacheWriteTokens !== undefined ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
      ...(usage.costUsd !== null ? { costUsd: usage.costUsd } : {}),
    });
  }
  return events;
}

/**
 * Import selected sessions idempotently. Unknown `(source, id)` pairs fail
 * honestly; already-imported keys are skipped without creating duplicates.
 */
export function importSessions(input: {
  repos: Repositories;
  items: ImportItemInput[];
  projectId?: string | null;
  profileId?: string | null;
  roots?: SessionImportRoots;
}): ImportOutcome {
  const roots = input.roots ?? defaultSessionImportRoots();
  const { repos } = input;
  const outcome: ImportOutcome = { imported: 0, skippedAlreadyImported: 0, failed: 0, threadIds: [], failures: [] };

  // Target resolution: explicit profile must exist; otherwise the first
  // existing profile is used; projectless threads are allowed (§4).
  let profileId = input.profileId ?? null;
  if (profileId !== null && !repos.profiles.get(profileId)) {
    for (const item of input.items) {
      outcome.failed += 1;
      outcome.failures.push({ source: item.source, id: item.id, reason: "profile not found" });
    }
    return outcome;
  }
  if (profileId === null) profileId = repos.profiles.list()[0]?.id ?? null;
  if (profileId === null) {
    for (const item of input.items) {
      outcome.failed += 1;
      outcome.failures.push({ source: item.source, id: item.id, reason: "no profile available" });
    }
    return outcome;
  }
  const projectId = input.projectId ?? null;
  if (projectId !== null && !repos.projects.get(projectId)) {
    for (const item of input.items) {
      outcome.failed += 1;
      outcome.failures.push({ source: item.source, id: item.id, reason: "project not found" });
    }
    return outcome;
  }

  for (const item of input.items) {
    const key = importKey(item.source, item.id);
    try {
      if (repos.threads.findByHarnessSessionId(key)) {
        outcome.skippedAlreadyImported += 1;
        continue;
      }
      const parsed = loadParsed(item.source, item, roots);
      if (!parsed) {
        outcome.failed += 1;
        outcome.failures.push({ source: item.source, id: item.id, reason: "unknown session id" });
        continue;
      }
      const now = Date.now();
      const createdAt = parsed.createdAt ?? now;
      const updatedAt = parsed.updatedAt ?? createdAt;
      const thread = repos.threads.createImported({
        title: fallbackTitle(item.source, parsed),
        harnessSessionId: key,
        profileId,
        projectId,
        model: parsed.model,
        createdAt,
        updatedAt,
      });
      // Resume-compat mapping (deliberately non-resumable `import:` prefix).
      repos.threadSessions.upsert({ threadId: thread.id, profileId, harnessSessionId: key });
      let seqFallback = updatedAt;
      for (const msg of parsed.messages) {
        const at = msg.createdAt ?? seqFallback;
        seqFallback = at;
        for (const event of messagesToEvents(msg)) {
          repos.threadEvents.appendImported(thread.id, IMPORT_ACTOR, event, at);
        }
      }
      outcome.imported += 1;
      outcome.threadIds.push(thread.id);
    } catch (e) {
      outcome.failed += 1;
      outcome.failures.push({
        source: item.source,
        id: item.id,
        reason: e instanceof Error ? e.message.slice(0, 200) : "import failed",
      });
    }
  }
  return outcome;
}
