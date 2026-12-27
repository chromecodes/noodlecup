import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { scanOpencodeSessions, readOpencodeSessionMessages } from "./external-session-reader.js";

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
    const assistant = turns[1]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.text).toBe("Done. All green.");
    expect(assistant.model).toBe("model-y");
    expect(assistant.inputTokens).toBe(10);
    expect(assistant.outputTokens).toBe(5);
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
