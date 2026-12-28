import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { NormalizedEvent } from "@noodlecup/domain";
import {
  fingerprintImportEvents,
  type ImportBatchEvent,
  type Repositories,
} from "@noodlecup/db";
import { redactObject, redactSecrets } from "../../security/redact.js";
import { loadOpencodeSession, scanOpencode } from "./opencode-parser.js";
import { discoverAntigravityTranscripts, parseAntigravityTranscriptFile } from "./antigravity-parser.js";
import { discoverPiSessionFiles, parsePiSessionFile } from "./pi-parser.js";
import { loadBbChildren, loadBbSession, scanBb } from "./bb-parser.js";
import { loadT3Children, loadT3Session, scanT3 } from "./t3-parser.js";
import {
  IMPORT_SOURCES,
  importKey,
  type DiscoveredChildSummary,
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
    bbDbPath: join(home, ".bb", "bb.db"),
    t3DbPath: join(home, ".t3", "userdata", "statev2.sqlite"),
  };
}

function findExistingThread(repos: Repositories, key: string) {
  return repos.threads.findByImportKey(key) ?? repos.threads.findByHarnessSessionId(key);
}

function isAlreadyImported(repos: Repositories, key: string): boolean {
  return findExistingThread(repos, key) !== null;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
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
  if (source === "bb") {
    if (!roots.bbDbPath || !existsSync(roots.bbDbPath)) return null;
    return loadBbSession(roots.bbDbPath, item.id);
  }
  if (source === "t3") {
    if (!roots.t3DbPath || !existsSync(roots.t3DbPath)) return null;
    return loadT3Session(roots.t3DbPath, item.id);
  }
  const { files } = discoverAntigravityTranscripts(roots.antigravityBrainDirs, { limit: 2000 });
  const match = files.find((f) => f.id === item.id);
  if (!match) return null;
  if (!roots.antigravityBrainDirs.some((dir) => isWithinRoot(dir, match.path))) return null;
  return parseAntigravityTranscriptFile(resolve(match.path), match.id);
}

function loadChildrenForSource(source: ImportSource, id: string, roots: SessionImportRoots): DiscoveredChildSummary[] {
  const raw =
    source === "bb" && roots.bbDbPath
      ? loadBbChildren(roots.bbDbPath, id)
      : source === "t3" && roots.t3DbPath
        ? loadT3Children(roots.t3DbPath, id)
        : [];
  return raw.map((c) => ({
    id: c.id,
    parentId: c.parentId,
    title: c.title ? redactSecrets(c.title) : null,
    model: c.model,
    status: c.status,
    depth: c.depth,
  }));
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
  const alreadyImported = isAlreadyImported(input.repos, importKey(input.source, resolvedId));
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
  const children = loadChildrenForSource(input.source, resolvedId, roots);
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
    children,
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
  const wanted: ImportSource[] = input.source && input.source !== "all" ? [input.source] : [...IMPORT_SOURCES];
  const sources = {} as Record<ImportSource, SourceScanStatus>;
  for (const s of IMPORT_SOURCES) {
    if (!wanted.includes(s)) sources[s] = { available: false, root: null, sessionCount: 0, error: null };
  }
  const sessions: DiscoveredSession[] = [];

  const markImported = (list: DiscoveredSession[]): void => {
    for (const s of list) {
      s.alreadyImported = isAlreadyImported(input.repos, importKey(s.source, s.id));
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
        subagentCount: 0,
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
      subagentCount: 0,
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
        subagentCount: 0,
        alreadyImported: false,
      });
    }
    markImported(list);
    sessions.push(...list);
    const anyRoot = roots.antigravityBrainDirs.find((d) => existsSync(d)) ?? null;
    sources.antigravity = statusFor(anyRoot, anyRoot !== null, list.length, error, truncated);
  }

  if (wanted.includes("bb")) {
    const dbPath = roots.bbDbPath ?? "";
    const dbExists = Boolean(dbPath) && existsSync(dbPath);
    const metas = dbExists ? scanBb(dbPath, limit + 1) : [];
    const truncated = metas.length > limit;
    const bounded = truncated ? metas.slice(0, limit) : metas;
    const list: DiscoveredSession[] = bounded.map((m) => ({
      source: "bb" as const,
      id: m.id,
      title: m.title ? truncateTitle(m.title) : `bb thread ${m.id.slice(0, 8)}`,
      subtitle: m.cwd,
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      messageCount: m.messageCount,
      subagentCount: m.subagentCount,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.bb = statusFor(dbExists ? dbPath : null, dbExists, list.length, null, truncated);
  }

  if (wanted.includes("t3")) {
    const dbPath = roots.t3DbPath ?? "";
    const dbExists = Boolean(dbPath) && existsSync(dbPath);
    const metas = dbExists ? scanT3(dbPath, limit + 1) : [];
    const truncated = metas.length > limit;
    const bounded = truncated ? metas.slice(0, limit) : metas;
    const list: DiscoveredSession[] = bounded.map((m) => ({
      source: "t3" as const,
      id: m.id,
      title: m.title ? truncateTitle(m.title) : `T3 Code thread ${m.id.slice(0, 8)}`,
      subtitle: m.cwd,
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      messageCount: m.messageCount,
      subagentCount: m.subagentCount,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.t3 = statusFor(dbExists ? dbPath : null, dbExists, list.length, null, truncated);
  }

  sessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { sources, sessions };
}

/**
 * Non-blocking async scan yielding to the Node event loop every few files
 * and between sources so Electron/HTTP/WS stay responsive during rescans.
 */
export async function scanLocalSessionsAsync(input: {
  repos: Repositories;
  source?: ImportSource | "all";
  limit?: number;
  roots?: SessionImportRoots;
}): Promise<SessionScanResult> {
  const roots = input.roots ?? defaultSessionImportRoots();
  const limit = Math.max(1, input.limit ?? 200);
  const wanted: ImportSource[] = input.source && input.source !== "all" ? [input.source] : [...IMPORT_SOURCES];
  const sources = {} as Record<ImportSource, SourceScanStatus>;
  for (const s of IMPORT_SOURCES) {
    if (!wanted.includes(s)) sources[s] = { available: false, root: null, sessionCount: 0, error: null };
  }
  const sessions: DiscoveredSession[] = [];

  const markImported = (list: DiscoveredSession[]): void => {
    for (const s of list) {
      s.alreadyImported = isAlreadyImported(input.repos, importKey(s.source, s.id));
    }
  };

  if (wanted.includes("pi")) {
    const { files, error } = discoverPiSessionFiles(roots.piSessionsDir, { limit: limit + 1 });
    const truncated = files.length > limit;
    const bounded = truncated ? files.slice(0, limit) : files;
    const list: DiscoveredSession[] = [];
    for (let i = 0; i < bounded.length; i++) {
      if (i > 0 && i % 10 === 0) await yieldToEventLoop();
      const f = bounded[i]!;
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
        subagentCount: 0,
        alreadyImported: false,
      });
    }
    markImported(list);
    sessions.push(...list);
    const piRootExists = existsSync(roots.piSessionsDir);
    sources.pi = statusFor(piRootExists ? roots.piSessionsDir : null, piRootExists, list.length, error, truncated);
    await yieldToEventLoop();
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
      subagentCount: 0,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.opencode = statusFor(dbExists ? roots.opencodeDbPath : null, dbExists, list.length, null, truncated);
    await yieldToEventLoop();
  }

  if (wanted.includes("antigravity")) {
    const { files, error } = discoverAntigravityTranscripts(roots.antigravityBrainDirs, { limit: limit + 1 });
    const truncated = files.length > limit;
    const bounded = truncated ? files.slice(0, limit) : files;
    const list: DiscoveredSession[] = [];
    for (let i = 0; i < bounded.length; i++) {
      if (i > 0 && i % 10 === 0) await yieldToEventLoop();
      const f = bounded[i]!;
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
        subagentCount: 0,
        alreadyImported: false,
      });
    }
    markImported(list);
    sessions.push(...list);
    const anyRoot = roots.antigravityBrainDirs.find((d) => existsSync(d)) ?? null;
    sources.antigravity = statusFor(anyRoot, anyRoot !== null, list.length, error, truncated);
    await yieldToEventLoop();
  }

  if (wanted.includes("bb")) {
    const dbPath = roots.bbDbPath ?? "";
    const dbExists = Boolean(dbPath) && existsSync(dbPath);
    const metas = dbExists ? scanBb(dbPath, limit + 1) : [];
    const truncated = metas.length > limit;
    const bounded = truncated ? metas.slice(0, limit) : metas;
    const list: DiscoveredSession[] = bounded.map((m) => ({
      source: "bb" as const,
      id: m.id,
      title: m.title ? truncateTitle(m.title) : `bb thread ${m.id.slice(0, 8)}`,
      subtitle: m.cwd,
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      messageCount: m.messageCount,
      subagentCount: m.subagentCount,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.bb = statusFor(dbExists ? dbPath : null, dbExists, list.length, null, truncated);
    await yieldToEventLoop();
  }

  if (wanted.includes("t3")) {
    const dbPath = roots.t3DbPath ?? "";
    const dbExists = Boolean(dbPath) && existsSync(dbPath);
    const metas = dbExists ? scanT3(dbPath, limit + 1) : [];
    const truncated = metas.length > limit;
    const bounded = truncated ? metas.slice(0, limit) : metas;
    const list: DiscoveredSession[] = bounded.map((m) => ({
      source: "t3" as const,
      id: m.id,
      title: m.title ? truncateTitle(m.title) : `T3 Code thread ${m.id.slice(0, 8)}`,
      subtitle: m.cwd,
      model: m.model,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      messageCount: m.messageCount,
      subagentCount: m.subagentCount,
      alreadyImported: false,
    }));
    markImported(list);
    sessions.push(...list);
    sources.t3 = statusFor(dbExists ? dbPath : null, dbExists, list.length, null, truncated);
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
            ...(t.input !== undefined ? { input: redactObject(t.input) } : {}),
            ...(t.output !== undefined ? { output: redactSecrets(t.output) } : {}),
            ...(t.error !== undefined ? { error: redactSecrets(t.error) } : {}),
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
    events.push({
      type: "tool_call",
      toolCallId: tool.id,
      name: tool.name,
      ...(tool.input !== undefined ? { input: tool.input } : {}),
    });
    const errorText = tool.error ?? (tool.isError ? "tool reported an error" : undefined);
    events.push({
      type: "tool_result",
      toolCallId: tool.id,
      name: tool.name,
      ...(tool.output !== undefined ? { output: tool.output } : {}),
      ...(errorText !== undefined ? { error: errorText } : {}),
      ...(tool.isError || errorText !== undefined ? { isError: true } : {}),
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

/** Deep-redact every text surface of a normalized event before persistence. */
function redactNormalizedEvent(event: NormalizedEvent): NormalizedEvent {
  switch (event.type) {
    case "user_message":
    case "assistant_delta":
    case "assistant_message":
    case "thinking":
      return { ...event, text: redactSecrets(event.text) };
    case "tool_call":
      return {
        ...event,
        name: redactSecrets(event.name),
        ...(event.input !== undefined ? { input: redactObject(event.input) } : {}),
      };
    case "tool_result":
      return {
        ...event,
        ...(event.name !== undefined ? { name: redactSecrets(event.name) } : {}),
        ...(event.output !== undefined ? { output: redactSecrets(event.output) } : {}),
        ...(event.error !== undefined ? { error: redactSecrets(event.error) } : {}),
      };
    case "permission_request":
      return {
        ...event,
        ...(event.title !== undefined ? { title: redactSecrets(event.title) } : {}),
        ...(event.description !== undefined ? { description: redactSecrets(event.description) } : {}),
      };
    case "permission_response":
      return event;
    case "error":
      return { ...event, message: redactSecrets(event.message) };
    case "status":
      return event;
    case "compaction":
      return {
        ...event,
        ...(event.error !== undefined ? { error: redactSecrets(event.error) } : {}),
      };
    case "context_usage":
      return event;
    case "handoff":
      return { ...event, profileName: redactSecrets(event.profileName) };
    case "usage":
      return event;
    case "html_artifact":
      return {
        ...event,
        title: redactSecrets(event.title),
        previewUrl: redactSecrets(event.previewUrl),
      };
  }
}

/**
 * Build the chronological persisted batch for one parsed session without
 * blocking the Node event loop: yields every `chunkSize` events during secret
 * redaction so large imports never freeze HTTP/WS/Electron UI responsiveness.
 */
async function buildImportedBatchAsync(
  parsed: ParsedExternalSession,
  fallbackTimestamp: number,
  chunkSize = 250,
): Promise<ImportBatchEvent[]> {
  const batch: ImportBatchEvent[] = [];
  if (parsed.events !== undefined) {
    for (let i = 0; i < parsed.events.length; i++) {
      if (i > 0 && i % chunkSize === 0) await yieldToEventLoop();
      const parsedEvent = parsed.events[i]!;
      batch.push({
        event: redactNormalizedEvent(parsedEvent.event),
        createdAt: parsedEvent.createdAt ?? fallbackTimestamp,
      });
    }
    return batch;
  }
  let seqFallback = fallbackTimestamp;
  for (let i = 0; i < parsed.messages.length; i++) {
    if (i > 0 && i % Math.max(25, Math.floor(chunkSize / 4)) === 0) await yieldToEventLoop();
    const msg = parsed.messages[i]!;
    const at = msg.createdAt ?? seqFallback;
    seqFallback = at;
    for (const event of messagesToEvents(msg)) {
      batch.push({ event, createdAt: at });
    }
  }
  return batch;
}
/** Extract real `importedAt` from `fork_source_json`, or `null` when absent/invalid. */
function importedAtFromForkSource(forkSourceJson: string | null | undefined): number | null {
  if (!forkSourceJson) return null;
  try {
    const parsed = JSON.parse(forkSourceJson) as { importedAt?: unknown };
    return typeof parsed.importedAt === "number" && Number.isFinite(parsed.importedAt)
      ? parsed.importedAt
      : null;
  } catch {
    return null;
  }
}

/**
 * Import selected sessions idempotently, atomically per thread, and
 * non-blockingly across subagent trees.
 *
 * - Events for each thread are inserted in one SQLite transaction via
 *   `appendImportedBatch()` (zero per-event transaction thrashing).
 * - Yields to the Node event loop between child threads so HTTP/WS/Electron
 *   stay responsive on massive trees.
 * - Partial-import repair: when `includeSubagents` is true and a root thread
 *   already exists, missing descendant subagent threads are still backfilled
 *   without duplicating the root.
 */
export async function importSessions(input: {
  repos: Repositories;
  items: ImportItemInput[];
  projectId?: string | null;
  profileId?: string | null;
  includeSubagents?: boolean;
  forkMode?: boolean;
  roots?: SessionImportRoots;
}): Promise<ImportOutcome> {
  const roots = input.roots ?? defaultSessionImportRoots();
  const includeSubagents = input.includeSubagents ?? true;
  const forkMode = input.forkMode ?? true;
  const { repos } = input;
  const outcome: ImportOutcome = {
    imported: 0,
    skippedAlreadyImported: 0,
    backfilledSubagents: 0,
    repairedImports: 0,
    repairedEvents: 0,
    failed: 0,
    threadIds: [],
    subagentThreadIds: [],
    failures: [],
  };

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

  /**
   * Lossless repair for an already-imported thread: re-parse the source and
   * compare its deterministic fingerprint against the imported portion of the
   * persisted thread. When they differ, atomically replace only imported rows
   * (post-import live events and subagent summary links are preserved).
   */
  const repairExistingThread = async (opts: {
    source: ImportSource;
    externalId: string;
    thread: { id: string; updatedAt: number; forkSourceJson?: string | null; importKey?: string | null };
  }): Promise<void> => {
    // Re-sync isolation invariant: never touch thread_events on non-imported rows.
    if (!opts.thread.importKey) return;
    await yieldToEventLoop();
    const parsed = loadParsed(opts.source, { source: opts.source, id: opts.externalId }, roots);
    if (!parsed) return;
    const importedAt = importedAtFromForkSource(opts.thread.forkSourceJson) ?? opts.thread.updatedAt;
    const batch = await buildImportedBatchAsync(parsed, parsed.updatedAt ?? parsed.createdAt ?? 0);
    if (batch.length === 0) return;
    await yieldToEventLoop();
    const freshFingerprint = fingerprintImportEvents(batch);
    const existing = repos.threadEvents.fingerprintImportedEvents(opts.thread.id, importedAt);
    if (existing.fingerprint === freshFingerprint && existing.importedCount === batch.length) {
      return;
    }
    await yieldToEventLoop();
    const result = repos.threadEvents.replaceImportedEvents(
      opts.thread.id,
      IMPORT_ACTOR,
      batch,
      importedAt,
      freshFingerprint,
    );
    if (result.replaced) {
      outcome.repairedImports += 1;
      outcome.repairedEvents += result.afterImported;
    }
  };

  const persistParsedThread = async (opts: {
    source: ImportSource;
    externalId: string;
    parsed: ParsedExternalSession;
    parentThreadId: string | null;
    childCount: number;
    targetProjectId?: string | null;
  }) => {
    const key = importKey(opts.source, opts.externalId);
    const now = Date.now();
    const createdAt = opts.parsed.createdAt ?? now;
    const updatedAt = opts.parsed.updatedAt ?? createdAt;
    const forkSourceJson = JSON.stringify({
      source: opts.source,
      externalId: opts.externalId,
      originalTitle: opts.parsed.title,
      childCount: opts.childCount,
      importedAt: now,
      forkMode,
    });
    // Fork mode: leave harnessSessionId = null and skip writing a fake
    // `import:...` thread_sessions row so the user's VERY NEXT message starts
    // a live provider session seeded via SessionManager.maybeQueueHandoff!
    const thread = repos.threads.createImported({
      title: fallbackTitle(opts.source, opts.parsed),
      harnessSessionId: forkMode ? null : key,
      importKey: key,
      parentThreadId: opts.parentThreadId,
      forkSourceJson,
      visibility: "visible",
      notifyParent: "off",
      originKind: "import",
      profileId: profileId!,
      projectId: opts.targetProjectId !== undefined ? opts.targetProjectId : projectId,
      model: opts.parsed.model,
      createdAt,
      updatedAt,
    });
    if (!forkMode) {
      // Legacy archive mode: non-resumable `import:` marker in thread_sessions.
      repos.threadSessions.upsert({ threadId: thread.id, profileId: profileId!, harnessSessionId: key });
    }
    const batch = await buildImportedBatchAsync(opts.parsed, updatedAt);
    if (batch.length > 0) {
      await yieldToEventLoop();
      repos.threadEvents.appendImportedBatch(thread.id, IMPORT_ACTOR, batch);
    }
    return thread;
  };

  const importChildrenForRoot = async (opts: {
    source: ImportSource;
    externalRootId: string;
    rootThreadId: string;
    rootUpdatedAt: number;
    rootProjectId: string | null;
    isBackfill: boolean;
  }): Promise<void> => {
    const children = loadChildrenForSource(opts.source, opts.externalRootId, roots);
    if (children.length === 0) return;

    const importedIdByExternal = new Map<string, string>([[opts.externalRootId, opts.rootThreadId]]);
    const visited = new Set<string>([opts.externalRootId]);
    const clonedSummaryLines: string[] = [];

    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const childKey = importKey(opts.source, child.id);
      const existingChild = findExistingThread(repos, childKey);
      // Yield before each child so HTTP/WS/Electron stay responsive on huge trees.
      await yieldToEventLoop();
      if (existingChild) {
        importedIdByExternal.set(child.id, existingChild.id);
        await repairExistingThread({ source: opts.source, externalId: child.id, thread: existingChild });
        outcome.skippedAlreadyImported += 1;
        continue;
      }

      const childParsed = loadParsed(opts.source, { source: opts.source, id: child.id }, roots);
      if (!childParsed) continue;
      const mappedParentId = importedIdByExternal.get(child.parentId) ?? opts.rootThreadId;
      const childThread = await persistParsedThread({
        source: opts.source,
        externalId: child.id,
        parsed: childParsed,
        parentThreadId: mappedParentId,
        childCount: 0,
        targetProjectId: opts.rootProjectId,
      });
      importedIdByExternal.set(child.id, childThread.id);
      outcome.imported += 1;
      if (opts.isBackfill) outcome.backfilledSubagents += 1;
      outcome.subagentThreadIds.push(childThread.id);
      const safeTitle = redactSecrets(childThread.title).replace(/[\[\]]/g, "");
      clonedSummaryLines.push(`- [${safeTitle}](noodlecup-thread://${childThread.id})`);
    }

    if (clonedSummaryLines.length > 0) {
      const hasExistingSummary =
        !opts.isBackfill
          ? false
          : repos.threadEvents.hasEventContaining(opts.rootThreadId, "noodlecup-thread://") &&
            clonedSummaryLines.every((line) => {
              const idMatch = line.match(/noodlecup-thread:\/\/([^\)]+)\)/);
              return idMatch ? repos.threadEvents.hasEventContaining(opts.rootThreadId, idMatch[1]!) : false;
            });
      if (!hasExistingSummary) {
        const prefix = opts.isBackfill ? "Backfilled" : "Cloned";
        repos.threadEvents.appendImportedBatch(opts.rootThreadId, IMPORT_ACTOR, [
          {
            createdAt: opts.rootUpdatedAt,
            event: {
              type: "assistant_message",
              text: `${prefix} ${clonedSummaryLines.length} subagent thread${clonedSummaryLines.length === 1 ? "" : "s"} from ${opts.source}:\n${clonedSummaryLines.join("\n")}`,
            },
          },
        ]);
      }
    }
  };

  for (const item of input.items) {
    const key = importKey(item.source, item.id);
    try {
      const existingRoot = findExistingThread(repos, key);
      if (existingRoot) {
        outcome.skippedAlreadyImported += 1;
        await repairExistingThread({ source: item.source, externalId: item.id, thread: existingRoot });
        if (includeSubagents && (item.source === "bb" || item.source === "t3")) {
          await importChildrenForRoot({
            source: item.source,
            externalRootId: item.id,
            rootThreadId: existingRoot.id,
            rootUpdatedAt: existingRoot.updatedAt,
            rootProjectId: existingRoot.projectId,
            isBackfill: true,
          });
        }
        continue;
      }
      await yieldToEventLoop();
      const parsed = loadParsed(item.source, item, roots);
      if (!parsed) {
        outcome.failed += 1;
        outcome.failures.push({ source: item.source, id: item.id, reason: "unknown session id" });
        continue;
      }
      const childCount =
        includeSubagents && (item.source === "bb" || item.source === "t3")
          ? loadChildrenForSource(item.source, item.id, roots).length
          : 0;
      const rootThread = await persistParsedThread({
        source: item.source,
        externalId: item.id,
        parsed,
        parentThreadId: null,
        childCount,
      });
      outcome.imported += 1;
      outcome.threadIds.push(rootThread.id);

      if (includeSubagents && (item.source === "bb" || item.source === "t3") && childCount > 0) {
        await importChildrenForRoot({
          source: item.source,
          externalRootId: item.id,
          rootThreadId: rootThread.id,
          rootUpdatedAt: parsed.updatedAt ?? Date.now(),
          rootProjectId: rootThread.projectId,
          isBackfill: false,
        });
      }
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
