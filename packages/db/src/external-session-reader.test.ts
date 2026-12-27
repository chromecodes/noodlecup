import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  MAX_RAW_EVENT_JSON_CHARS,
  capJsonStrings,
  compactExternalJson,
  iterateBbThreadEvents,
  scanOpencodeSessions,
  readOpencodeSessionMessages,
  scanBbThreads,
  readBbThreadMeta,
  readBbThreadChildrenTree,
  readBbThreadEvents,
  truncateWithMarker,
  writeSyntheticBbDb,
  writeSyntheticLargeBbDb,
  writeSyntheticLosslessBbDb,
  writeSyntheticLosslessT3Db,
  scanT3Threads,
  readT3ThreadMeta,
  readT3ThreadChildrenTree,
  readT3ThreadMessages,
  readT3ThreadTurnItems,
  writeSyntheticT3Db,
} from "./external-session-reader.js";
import { openDb, migrate } from "./client.js";
import {
  createRepositories,
  fingerprintImportEvents,
  isImportedSubagentSummaryRow,
  type ImportBatchEvent,
} from "./repositories.js";

/**
 * Synthetic OpenCode-shaped SQLite fixture (zero private data). The fixture
 * is built with a normal writable connection, then exercised exclusively
 * through the read-only reader APIs.
 */

let dir: string;
let dbPath: string;

function buildFixture(): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (
      id text PRIMARY KEY,
      project_id text NOT NULL,
      directory text NOT NULL,
      title text,
      model text,
      cost real DEFAULT 0 NOT NULL,
      tokens_input integer DEFAULT 0 NOT NULL,
      tokens_output integer DEFAULT 0 NOT NULL,
      time_created integer NOT NULL,
      time_updated integer NOT NULL
    );
    CREATE TABLE session_message (
      id text PRIMARY KEY,
      session_id text NOT NULL,
      type text NOT NULL,
      seq integer NOT NULL,
      time_created integer NOT NULL,
      time_updated integer NOT NULL,
      data text NOT NULL
    );
    CREATE TABLE session_part (
      message_id text NOT NULL,
      ordinal integer NOT NULL,
      session_id text NOT NULL,
      type text NOT NULL,
      data text NOT NULL,
      PRIMARY KEY (message_id, ordinal)
    );
  `);
  const insSession = db.prepare(
    `INSERT INTO session_v2 (id, project_id, directory, title, model, cost, tokens_input, tokens_output, time_created, time_updated)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  );
  insSession.run("ses_a", "p1", "/tmp/proj-a", "Fix the widget", "model-x", 0.01, 100, 50, 1000, 2000);
  insSession.run("ses_b", "p1", "/tmp/proj-b", null, null, 0, 0, 0, 3000, 4000);
  const insMsg = db.prepare(
    `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?,?,?,?,?,?,?)`,
  );
  insMsg.run("m1", "ses_a", "user", 1, 1000, 1000, JSON.stringify({ time: { created: 1000 }, text: "hello world", files: [], agents: [] }));
  insMsg.run("m2", "ses_a", "assistant", 2, 1100, 1200, JSON.stringify({
    time: { created: 1100, completed: 1200 },
    model: { id: "model-y", providerID: "p" },
    cost: 0.002,
    tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
  }));
  insMsg.run("m3", "ses_a", "idle", 3, 1300, 1300, JSON.stringify({ outcome: "idle" }));
  const insPart = db.prepare(
    `INSERT INTO session_part (message_id, ordinal, session_id, type, data) VALUES (?,?,?,?,?)`,
  );
  insPart.run("m2", 0, "ses_a", "text", JSON.stringify({ type: "text", text: "Done. " }));
  insPart.run("m2", 1, "ses_a", "text", JSON.stringify({ type: "text", text: "All green." }));
  insPart.run("m2", 2, "ses_a", "tool", JSON.stringify({ type: "tool", id: "call_1", name: "bash", state: "output" }));
  db.close();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "nc-extreader-"));
  dbPath = join(dir, "opencode.db");
  buildFixture();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("scanOpencodeSessions", () => {
  it("returns synthetic session metadata, newest first", () => {
    const sessions = scanOpencodeSessions(dbPath);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.id).toBe("ses_b"); // time_updated 4000 > 2000
    expect(sessions[0]!.messageCount).toBe(0);
    expect(sessions[1]!.id).toBe("ses_a");
    expect(sessions[1]!.title).toBe("Fix the widget");
    expect(sessions[1]!.directory).toBe("/tmp/proj-a");
    expect(sessions[1]!.costUsd).toBe(0.01);
    expect(sessions[1]!.createdAt).toBe(1000);
    expect(sessions[1]!.updatedAt).toBe(2000);
    expect(sessions[1]!.messageCount).toBe(3);
    // Older schema without reasoning/cache columns → honest nulls.
    expect(sessions[1]!.reasoningTokens).toBeNull();
    expect(sessions[1]!.cacheReadTokens).toBeNull();
    expect(sessions[1]!.cacheWriteTokens).toBeNull();
  });

  it("respects the limit option", () => {
    expect(scanOpencodeSessions(dbPath, { limit: 1 })).toHaveLength(1);
  });

  it("returns [] for a missing file without throwing", () => {
    expect(scanOpencodeSessions(join(dir, "nope.db"))).toEqual([]);
  });

  it("returns [] for a schema mismatch without throwing", () => {
    const foreign = join(dir, "foreign.db");
    const db = new DatabaseSync(foreign);
    db.exec(`CREATE TABLE something_else (id text); INSERT INTO something_else VALUES ('x');`);
    db.close();
    expect(scanOpencodeSessions(foreign)).toEqual([]);
    expect(readOpencodeSessionMessages(foreign, "x")).toEqual([]);
  });

  it("never modifies the source file (byte-identical after reads)", () => {
    const before = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    scanOpencodeSessions(dbPath);
    readOpencodeSessionMessages(dbPath, "ses_a");
    const after = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    expect(after).toBe(before);
  });
});

describe("readOpencodeSessionMessages", () => {
  it("extracts user text and assistant parts with honest usage", () => {
    const turns = readOpencodeSessionMessages(dbPath, "ses_a");
    expect(turns).toHaveLength(2); // idle messages are not conversation turns
    const user = turns[0]!;
    expect(user.role).toBe("user");
    expect(user.text).toBe("hello world");
    expect(user.createdAt).toBe(1000);
    expect(user.reasoningTokens).toBeNull();
    expect(user.cacheReadTokens).toBeNull();
    const assistant = turns[1]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.text).toBe("Done. All green.");
    expect(assistant.model).toBe("model-y");
    expect(assistant.inputTokens).toBe(10);
    expect(assistant.outputTokens).toBe(5);
    // Fixture reports reasoning: 0 and cache {read: 0, write: 0} → real zeros.
    expect(assistant.reasoningTokens).toBe(0);
    expect(assistant.cacheReadTokens).toBe(0);
    expect(assistant.cacheWriteTokens).toBe(0);
    expect(assistant.costUsd).toBe(0.002);
    expect(assistant.tools).toEqual([{ id: "call_1", name: "bash" }]);
  });

  it("returns [] for an unknown session id", () => {
    expect(readOpencodeSessionMessages(dbPath, "ses_missing")).toEqual([]);
  });

  it("keeps missing usage honest (null, never zero-fabricated)", () => {
    const turns = readOpencodeSessionMessages(dbPath, "ses_b");
    expect(turns).toEqual([]); // session b has no messages
  });
});

describe("OpenCode reasoning/cache passthrough (newer schema, verified on disk)", () => {
  let dir2: string;
  let dbPath2: string;

  beforeAll(() => {
    dir2 = mkdtempSync(join(tmpdir(), "nc-extreader-v2-"));
    dbPath2 = join(dir2, "opencode.db");
    const db = new DatabaseSync(dbPath2);
    db.exec(`
      CREATE TABLE session_v2 (
        id text PRIMARY KEY, project_id text NOT NULL, directory text NOT NULL, title text,
        model text, cost real DEFAULT 0 NOT NULL,
        tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL,
        tokens_reasoning integer DEFAULT 0 NOT NULL, tokens_cache_read integer DEFAULT 0 NOT NULL,
        tokens_cache_write integer DEFAULT 0 NOT NULL,
        time_created integer NOT NULL, time_updated integer NOT NULL
      );
      CREATE TABLE session_message (
        id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
        time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL
      );
      CREATE TABLE session_part (
        message_id text NOT NULL, ordinal integer NOT NULL, session_id text NOT NULL, type text NOT NULL,
        data text NOT NULL, PRIMARY KEY (message_id, ordinal)
      );
    `);
    db.prepare(
      `INSERT INTO session_v2 (id, project_id, directory, title, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("ses_v2", "p1", "/tmp/proj-v2", "Reasoning task", "model-z", 0.03, 500, 250, 120, 90000, 40, 1000, 2000);
    db.prepare(
      `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?,?,?,?,?,?,?)`,
    ).run("mv1", "ses_v2", "assistant", 1, 1100, 1200, JSON.stringify({
      time: { created: 1100, completed: 1200 },
      cost: 0.03,
      tokens: { input: 500, output: 250, reasoning: 120, cache: { read: 90000, write: 40 } },
    }));
    db.close();
  });

  afterAll(() => {
    rmSync(dir2, { recursive: true, force: true });
  });

  it("reads session-level tokens_reasoning / tokens_cache_read / tokens_cache_write", () => {
    const sessions = scanOpencodeSessions(dbPath2);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.reasoningTokens).toBe(120);
    expect(sessions[0]!.cacheReadTokens).toBe(90000);
    expect(sessions[0]!.cacheWriteTokens).toBe(40);
  });

  it("reads per-message data.tokens.reasoning and data.tokens.cache.{read,write}", () => {
    const turns = readOpencodeSessionMessages(dbPath2, "ses_v2");
    expect(turns).toHaveLength(1);
    const assistant = turns[0]!;
    expect(assistant.inputTokens).toBe(500);
    expect(assistant.outputTokens).toBe(250);
    expect(assistant.reasoningTokens).toBe(120);
    expect(assistant.cacheReadTokens).toBe(90000);
    expect(assistant.cacheWriteTokens).toBe(40);
    expect(assistant.costUsd).toBe(0.03);
  });
});

describe("bb & t3 read-only readers + MIGRATION_012", () => {
  let tmp: string;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "nc-bb-t3-"));
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("scans bb root threads, computes recursive subagentCount, reads events, and preserves SHA-256", () => {
    const bbDb = join(tmp, "bb.db");
    writeSyntheticBbDb(bbDb);
    const before = createHash("sha256").update(readFileSync(bbDb)).digest("hex");

    const roots = scanBbThreads(bbDb);
    expect(roots).toHaveLength(1);
    expect(roots[0]!.id).toBe("bb_root");
    expect(roots[0]!.cwd).toBe("/work/demo");
    expect(roots[0]!.model).toBe("claude-sonnet-4");
    expect(roots[0]!.subagentCount).toBe(2);
    expect(roots[0]!.messageCount).toBe(2);

    const children = readBbThreadChildrenTree(bbDb, "bb_root");
    expect(children.map((c) => [c.id, c.parentId, c.depth])).toEqual([
      ["bb_child", "bb_root", 1],
      ["bb_grandchild", "bb_child", 2],
    ]);

    const events = readBbThreadEvents(bbDb, "bb_root");
    expect(events.length).toBe(4);
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3, 4]);

    expect(readBbThreadMeta(bbDb, "bb_child")?.parentThreadId).toBe("bb_root");
    expect(scanBbThreads(join(tmp, "missing-bb.db"))).toEqual([]);

    const after = createHash("sha256").update(readFileSync(bbDb)).digest("hex");
    expect(after).toBe(before);
  });

  it("guards bb recursion against parent_thread_id cycles", () => {
    const bbCycle = join(tmp, "bb-cycle.db");
    writeSyntheticBbDb(bbCycle, { withCycle: true });
    const children = readBbThreadChildrenTree(bbCycle, "bb_root");
    expect(children.map((c) => c.id)).toEqual(["bb_child", "bb_grandchild"]);
  });

  it("scans t3 root threads, parses ISO timestamps, reads subagent tree/messages/items, and preserves SHA-256", () => {
    const t3Db = join(tmp, "statev2.sqlite");
    writeSyntheticT3Db(t3Db);
    const before = createHash("sha256").update(readFileSync(t3Db)).digest("hex");

    const roots = scanT3Threads(t3Db);
    expect(roots).toHaveLength(1);
    expect(roots[0]!.id).toBe("t3_root");
    expect(roots[0]!.cwd).toBe("/work/noodlecup");
    expect(roots[0]!.model).toBe("qwen4-35b");
    expect(roots[0]!.subagentCount).toBe(2);
    expect(roots[0]!.messageCount).toBe(2);
    expect(typeof roots[0]!.createdAt).toBe("number");

    const children = readT3ThreadChildrenTree(t3Db, "t3_root");
    expect(children.map((c) => [c.id, c.parentId, c.depth])).toEqual([
      ["t3_child", "t3_root", 1],
      ["t3_grand", "t3_child", 2],
    ]);

    const msgs = readT3ThreadMessages(t3Db, "t3_root");
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    const items = readT3ThreadTurnItems(t3Db, "t3_root");
    expect(items).toHaveLength(2);

    expect(readT3ThreadMeta(t3Db, "t3_child")?.parentThreadId).toBe("t3_root");
    expect(scanT3Threads(join(tmp, "missing-t3.sqlite"))).toEqual([]);

    const after = createHash("sha256").update(readFileSync(t3Db)).digest("hex");
    expect(after).toBe(before);
  });

  it("guards t3 recursion against subagent cycles", () => {
    const t3Cycle = join(tmp, "t3-cycle.sqlite");
    writeSyntheticT3Db(t3Cycle, { withCycle: true });
    const children = readT3ThreadChildrenTree(t3Cycle, "t3_root");
    expect(children.map((c) => c.id)).toEqual(["t3_child", "t3_grand"]);
  });

  it("MIGRATION_012 is idempotent and enforces unique non-null import_key while allowing null harness_session_id", () => {
    const db = openDb(":memory:");
    migrate(db); // re-run idempotently
    const repos = createRepositories(db);
    const profile = repos.profiles.create({
      name: "P",
      harnessId: "mock",
      authMethod: "api_key",
    });
    const root = repos.threads.createImported({
      title: "Root",
      harnessSessionId: null,
      importKey: "import:bb:r1",
      forkSourceJson: JSON.stringify({ source: "bb", externalId: "r1", importedAt: 1000, forkMode: true }),
      profileId: profile.id,
      createdAt: 1000,
      updatedAt: 2000,
    });
    const child = repos.threads.createImported({
      title: "Child",
      harnessSessionId: null,
      importKey: "import:bb:c1",
      parentThreadId: root.id,
      profileId: profile.id,
      createdAt: 1500,
      updatedAt: 2000,
    });
    expect(root.harnessSessionId).toBeNull();
    expect(root.importKey).toBe("import:bb:r1");
    expect(repos.threads.findByImportKey("import:bb:r1")?.id).toBe(root.id);
    expect(repos.threads.listChildren(root.id).map((c) => c.id)).toEqual([child.id]);
    expect(repos.threads.listImportedSessionKeys().has("import:bb:r1")).toBe(true);
    expect(() =>
      repos.threads.createImported({
        title: "Dup",
        harnessSessionId: null,
        importKey: "import:bb:r1",
        profileId: profile.id,
        createdAt: 1000,
        updatedAt: 2000,
      }),
    ).toThrow();
    db.close();
  });

  it("appendImportedBatch inserts atomically with monotonic seq and listSubagentsWithCounts avoids N+1", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "P", harnessId: "mock", authMethod: "api_key" });
    const root = repos.threads.createImported({
      title: "Root",
      harnessSessionId: null,
      importKey: "import:bb:batch-root",
      profileId: profile.id,
      createdAt: 1000,
      updatedAt: 1000,
    });
    const child = repos.threads.createImported({
      title: "Child",
      harnessSessionId: null,
      importKey: "import:bb:batch-child",
      parentThreadId: root.id,
      profileId: profile.id,
      createdAt: 1200,
      updatedAt: 1200,
    });
    const grand = repos.threads.createImported({
      title: "Grandchild",
      harnessSessionId: null,
      importKey: "import:bb:batch-grand",
      parentThreadId: child.id,
      profileId: profile.id,
      createdAt: 1300,
      updatedAt: 1300,
    });

    const batch = Array.from({ length: 1_500 }, (_, i) => ({
      createdAt: 2000 + i,
      event: { type: "assistant_message" as const, text: `msg ${i}` },
    }));
    const res = repos.threadEvents.appendImportedBatch(root.id, "local-user", batch);
    expect(res).toEqual({ inserted: 1_500, firstSeq: 1, lastSeq: 1_500 });
    expect(repos.threadEvents.countByThread(root.id)).toBe(1_500);
    expect(repos.threadEvents.hasEventContaining(root.id, "msg 1499")).toBe(true);
    expect(repos.threadEvents.hasEventContaining(root.id, "does-not-exist")).toBe(false);

    repos.threadEvents.appendImportedBatch(child.id, "local-user", [
      { createdAt: 3000, event: { type: "user_message", text: "child msg" } },
    ]);

    const tree = repos.threads.listSubagentsWithCounts(root.id);
    expect(tree.parent).toBeNull();
    expect(tree.subagents.map((s) => [s.id, s.depth, s.eventCount, s.harnessId])).toEqual([
      [child.id, 1, 1, "mock"],
      [grand.id, 2, 0, "mock"],
    ]);

    const childView = repos.threads.listSubagentsWithCounts(child.id);
    expect(childView.parent?.id).toBe(root.id);
    expect(childView.parent?.eventCount).toBe(1_500);
    expect(childView.subagents.map((s) => s.id)).toEqual([grand.id]);
    db.close();
  });

  it("caps oversized bb tool outputs with honest marker via iterateBbThreadEvents", () => {
    const bigDb = join(tmp, "bb-big-cap.db");
    writeSyntheticLargeBbDb(bigDb, {
      rootEventCount: 50,
      childCount: 1,
      childEventCount: 5,
      oversizedOutputChars: 300_000,
    });
    let seenCount = 0;
    let sawTruncatedMarker = false;
    const total = iterateBbThreadEvents(bigDb, "bb_big_root", (ev) => {
      seenCount += 1;
      if (ev.data && ev.data.includes("[truncated ")) sawTruncatedMarker = true;
    });
    expect(total).toBe(50);
    expect(seenCount).toBe(50);
    expect(sawTruncatedMarker).toBe(true);
    const t = truncateWithMarker("a".repeat(MAX_IMPORTED_TOOL_OUTPUT_CHARS + 25), MAX_IMPORTED_TOOL_OUTPUT_CHARS);
    expect(t.truncated).toBe(true);
    expect(t.text).toContain("[truncated 25 chars]");
    // Idempotent: already-marked text is never re-truncated or double-marked.
    const again = truncateWithMarker(t.text, MAX_IMPORTED_TOOL_OUTPUT_CHARS);
    expect(again).toEqual({ text: t.text, truncated: true });
    expect(again.text.match(/\[truncated /g)).toHaveLength(1);
  });

  it("caps JSON strings field-by-field while preserving valid JSON, and marks invalid raw JSON honestly", () => {
    const long = "x".repeat(MAX_IMPORTED_TOOL_OUTPUT_CHARS + 40);
    const capped = capJsonStrings({ nested: { text: long }, list: ["short", long], n: 7 }, MAX_IMPORTED_TOOL_OUTPUT_CHARS);
    expect(capped.n).toBe(7);
    expect(capped.list[0]).toBe("short");
    expect(capped.nested.text).toContain("[truncated 40 chars]");
    expect(capped.list[1]).toContain("[truncated 40 chars]");
    expect(() => JSON.parse(JSON.stringify(capped))).not.toThrow();

    const oversizedValid = JSON.stringify({
      keep: "ok",
      blob: "x".repeat(MAX_RAW_EVENT_JSON_CHARS + 500),
      extra: long,
    });
    expect(oversizedValid.length).toBeGreaterThan(MAX_RAW_EVENT_JSON_CHARS);
    const compacted = compactExternalJson(oversizedValid);
    expect(compacted.truncated).toBe(true);
    const parsed = JSON.parse(compacted.text) as { keep: string; blob: string };
    expect(parsed.keep).toBe("ok");
    expect(parsed.blob).toContain("[truncated ");

    const invalidRaw = `{not-json-${"y".repeat(MAX_RAW_EVENT_JSON_CHARS + 100)}`;
    const invalid = compactExternalJson(invalidRaw);
    expect(invalid.truncated).toBe(true);
    expect(invalid.text).toContain("[truncated ");
    expect(invalid.text.length).toBeLessThan(MAX_RAW_EVENT_JSON_CHARS + 64);
    expect(compactExternalJson(invalid.text).text).toBe(invalid.text);
  });

  it("reads retained bb outputs and all conversation event types while skipping noise, preserving SHA-256", () => {
    const losslessDb = join(tmp, "bb-lossless.db");
    writeSyntheticLosslessBbDb(losslessDb);
    const before = createHash("sha256").update(readFileSync(losslessDb)).digest("hex");

    const rows = readBbThreadEvents(losslessDb, "bb_lossless");
    expect(rows.length).toBeGreaterThan(45);
    for (const noiseType of [
      "provider/unhandled",
      "turn/input/accepted",
      "turn/started",
      "thread/extensionState/updated",
      "thread/identity",
      "thread/name/updated",
      "provider.env-resolved",
      "system/thread-provisioning",
      "client/thread/start",
      "item/toolCall/progress",
    ]) {
      expect(rows.some((r) => r.type === noiseType)).toBe(false);
    }
    for (const type of [
      "client/turn/requested",
      "item/started",
      "item/reasoning/textDelta",
      "item/completed",
      "system/interaction/lifecycle",
      "system/error",
      "system/thread/interrupted",
      "provider/error",
      "provider/warning",
      "client/turn/rejected",
      "system/operation",
      "thread/compacted",
      "thread/contextWindowUsage/updated",
      "thread/tokenUsage/updated",
      "turn/completed",
    ]) {
      expect(rows.some((r) => r.type === type)).toBe(true);
    }
    const fileChange = rows.find((r) => r.id === "ev_f1")!;
    expect(fileChange.retainedOutputs?.changes).toContain("FULL RETAINED DIFF");
    expect(fileChange.data).toContain("truncated.ts");
    const retainedResult = rows.find((r) => r.id === "ev_t2")!;
    expect(retainedResult.retainedOutputs?.result).toContain("FULL RETAINED TOOL RESULT");
    expect(rows.find((r) => r.id === "ev_child_u")).toBeUndefined();

    let iterated = 0;
    iterateBbThreadEvents(losslessDb, "bb_lossless", () => {
      iterated += 1;
    });
    expect(iterated).toBe(rows.length);
    const after = createHash("sha256").update(readFileSync(losslessDb)).digest("hex");
    expect(after).toBe(before);
  });

  it("reads real-schema T3 turn items with turn_item_id, payload types/timestamps and message rows, preserving SHA-256", () => {
    const losslessT3 = join(tmp, "statev2-lossless.sqlite");
    writeSyntheticLosslessT3Db(losslessT3);
    const before = createHash("sha256").update(readFileSync(losslessT3)).digest("hex");

    const roots = scanT3Threads(losslessT3);
    expect(roots.map((r) => r.id)).toEqual(["t3_lossless"]);
    const items = readT3ThreadTurnItems(losslessT3, "t3_lossless");
    expect(items).toHaveLength(21);
    expect(items.map((i) => i.id)).toContain("ti_user");
    expect(items.map((i) => i.id)).toContain("turn-item:message:m_notif");
    expect(items.some((i) => i.id.startsWith("item_"))).toBe(false);
    const cmd = items.find((i) => i.id === "ti_cmd_ok")!;
    expect(cmd.itemType).toBe("command_execution");
    expect(cmd.runId).toBe("run_1");
    expect(cmd.startedAt).toBe(Date.parse("2026-12-26T00:00:02.000Z"));
    // Payload completedAt wins over the newer column updated_at (00:09:59).
    expect(cmd.completedAt).toBe(Date.parse("2026-12-26T00:00:03.000Z"));
    expect(cmd.status).toBe("completed");

    const msgs = readT3ThreadMessages(losslessT3, "t3_lossless");
    expect(msgs.map((m) => m.id)).toEqual(["m_user", "m_assist", "m_notif", "m_unmatched"]);
    const after = createHash("sha256").update(readFileSync(losslessT3)).digest("hex");
    expect(after).toBe(before);
  });
});

describe("lossless import fingerprints & atomic repair primitives", () => {
  it("computes deterministic fingerprints independent of object key order", () => {
    const a: ImportBatchEvent = {
      createdAt: 1000,
      event: { type: "tool_call", toolCallId: "c1", name: "bash", input: { command: "ls", args: { b: 2, a: 1 } } },
    };
    const b: ImportBatchEvent = {
      createdAt: 1000,
      event: { type: "tool_call", toolCallId: "c1", name: "bash", input: { args: { a: 1, b: 2 }, command: "ls" } },
    };
    expect(fingerprintImportEvents([a])).toBe(fingerprintImportEvents([b]));
    expect(fingerprintImportEvents([a])).not.toBe(fingerprintImportEvents([{ ...a, createdAt: 1001 }]));
  });

  it("detects importer-generated subagent summaries only", () => {
    expect(
      isImportedSubagentSummaryRow({
        type: "assistant_message",
        payloadJson: JSON.stringify({ text: "Cloned 1 subagent thread from bb:\n- [Sub](noodlecup-thread://abc)" }),
      }),
    ).toBe(true);
    expect(
      isImportedSubagentSummaryRow({
        type: "assistant_message",
        payloadJson: JSON.stringify({ text: "Backfilled 2 subagent threads from t3:\n- [S](noodlecup-thread://x)" }),
      }),
    ).toBe(true);
    expect(
      isImportedSubagentSummaryRow({
        type: "assistant_message",
        payloadJson: JSON.stringify({ text: "ordinary message mentioning noodlecup-thread://abc" }),
      }),
    ).toBe(false);
    expect(
      isImportedSubagentSummaryRow({ type: "user_message", payloadJson: JSON.stringify({ text: "Cloned 1 subagent thread from bb: x" }) }),
    ).toBe(false);
  });

  it("fingerprints imported rows excluding post-import live events and summary links, then atomically replaces with idempotence", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "Repair", harnessId: "mock", authMethod: "api_key" });
    const thread = repos.threads.createImported({
      title: "Imported",
      harnessSessionId: null,
      importKey: "import:bb:repair-root",
      forkSourceJson: JSON.stringify({ source: "bb", externalId: "repair-root", importedAt: 5000, forkMode: true }),
      profileId: profile.id,
      createdAt: 1000,
      updatedAt: 4000,
    });
    const initial: ImportBatchEvent[] = [
      { createdAt: 1000, event: { type: "user_message", text: "hello" } },
      { createdAt: 1100, event: { type: "tool_call", toolCallId: "c1", name: "bash", input: { command: "ls" } } },
      { createdAt: 1200, event: { type: "tool_result", toolCallId: "c1", name: "bash", output: "old output" } },
    ];
    repos.threadEvents.appendImportedBatch(thread.id, "local-user", initial);
    const summaryRow = repos.threadEvents.appendImportedBatch(thread.id, "local-user", [
      {
        createdAt: 4000,
        event: {
          type: "assistant_message",
          text: "Cloned 1 subagent thread from bb:\n- [Child](noodlecup-thread://child-id)",
        },
      },
    ]);
    expect(summaryRow.lastSeq).toBe(4);
    const summaryPersisted = repos.threadEvents.listByThread(thread.id).at(-1)!;
    const live = repos.threadEvents.appendImported(
      thread.id,
      "local-user",
      { type: "user_message", text: "live after import" },
      6000,
    );

    const fp = repos.threadEvents.fingerprintImportedEvents(thread.id, 5000);
    expect(fp).toEqual({
      fingerprint: fingerprintImportEvents(initial),
      importedCount: 3,
      preservedCount: 2,
    });

    const fresh: ImportBatchEvent[] = [
      { createdAt: 1000, event: { type: "user_message", text: "hello" } },
      { createdAt: 1100, event: { type: "thinking", text: "new reasoning" } },
      { createdAt: 1100, event: { type: "tool_call", toolCallId: "c1", name: "bash", input: { command: "ls -la" } } },
      { createdAt: 1200, event: { type: "tool_result", toolCallId: "c1", name: "bash", output: "full output" } },
    ];
    const replaced = repos.threadEvents.replaceImportedEvents(thread.id, "local-user", fresh, 5000);
    expect(replaced).toEqual({ replaced: true, beforeImported: 3, afterImported: 4, preservedEvents: 2 });

    const rows = repos.threadEvents.listByThread(thread.id);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.slice(0, 4).map((r) => JSON.parse(r.payloadJson))).toEqual(fresh.map((f) => f.event));
    expect(rows[4]!.id).toBe(summaryPersisted.id);
    expect(rows[4]!.payloadJson).toBe(summaryPersisted.payloadJson);
    expect(rows[4]!.createdAt).toBe(4000);
    expect(rows[4]!.actorId).toBe(summaryPersisted.actorId);
    expect(rows[5]!.id).toBe(live.id);
    expect(rows[5]!.createdAt).toBe(6000);
    expect(rows[5]!.payloadJson).toBe(live.payloadJson);

    const threadAfter = repos.threads.get(thread.id)!;
    expect(threadAfter.forkSourceJson).toBe(thread.forkSourceJson);
    expect(threadAfter.updatedAt).toBeGreaterThanOrEqual(6000);
    expect(repos.threadEvents.fingerprintImportedEvents(thread.id, 5000)).toEqual({
      fingerprint: fingerprintImportEvents(fresh),
      importedCount: 4,
      preservedCount: 2,
    });

    // Second identical replace is a true no-op (idempotent re-sync).
    expect(repos.threadEvents.replaceImportedEvents(thread.id, "local-user", fresh, 5000)).toEqual({
      replaced: false,
      beforeImported: 4,
      afterImported: 4,
      preservedEvents: 2,
    });
    expect(repos.threadEvents.listByThread(thread.id).map((r) => r.id)).toEqual(
      rows.map((r) => r.id),
    );
    db.close();
  });
});
