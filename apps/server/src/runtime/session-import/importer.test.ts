import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRepositories,
  openDb,
  writeSyntheticBbDb,
  writeSyntheticLargeBbDb,
  writeSyntheticOpencodeDb,
  writeSyntheticT3Db,
  type Repositories,
} from "@noodlecup/db";
import { buildHandoffPrompt } from "../handoff.js";
import { SubagentService, type SubagentSessionDriver } from "../subagent-service.js";
import { importSessions, previewLocalSession, scanLocalSessions } from "./importer.js";
import type { SessionImportRoots } from "./types.js";

/**
 * End-to-end importer test on fully synthetic fixtures (zero private data):
 * fake Pi JSONL root, fake Antigravity brain root, and a synthetic
 * OpenCode-shaped SQLite DB. Covers scan, import, idempotent re-import,
 * lastReadAt semantics, secret redaction, and unknown-id rejection.
 */

let home: string;
let repos: Repositories;
let roots: SessionImportRoots;
let profileId: string;
const SYNTHETIC_TOKEN = "sk-ant-synthetic0000000000";

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "nc-import-"));
  const db = openDb(join(home, "noodlecup.db"));
  repos = createRepositories(db);
  const profile = repos.profiles.create({ harnessId: "pi", name: "Test", authMethod: "api_key" });
  profileId = profile.id;

  // Pi fixture root
  const piDir = join(home, "pi-sessions", "--home-demo--");
  mkdirSync(piDir, { recursive: true });
  writeFileSync(
    join(piDir, "2026-01-01T00-00-00-000Z_sess-pi-1.jsonl"),
    [
      JSON.stringify({ type: "session", version: 3, id: "sess-pi-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/home/demo" }),
      JSON.stringify({ type: "message", id: "m1", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: `use token ${SYNTHETIC_TOKEN} carefully` }], timestamp: "2026-01-01T00:00:01.000Z" } }),
      JSON.stringify({ type: "message", id: "m2", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "done" }], model: "acme/large", usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.001 } }, timestamp: "2026-01-01T00:00:02.000Z" } }),
    ].join("\n"),
  );

  // Antigravity fixture root
  const agyBrain = join(home, "agy-brain");
  const agySession = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  mkdirSync(join(agyBrain, agySession, ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    join(agyBrain, agySession, ".system_generated", "logs", "transcript.jsonl"),
    JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-02-01T00:00:00Z", content: "<USER_REQUEST>\nhello antigravity\n</USER_REQUEST>" }),
  );

  // OpenCode fixture DB (synthetic builder lives in packages/db — SQL boundary)
  const ocPath = join(home, "opencode.db");
  writeSyntheticOpencodeDb(ocPath, { sessionId: "ses_x", title: "Imported task", directory: "/tmp/x", model: "m", userText: "run it", createdAt: 5000, updatedAt: 6000 });

  // BB & T3 Code fixture DBs (synthetic builders live in packages/db — SQL boundary)
  const bbPath = join(home, "bb.db");
  writeSyntheticBbDb(bbPath);
  const t3Path = join(home, "statev2.sqlite");
  writeSyntheticT3Db(t3Path);

  roots = {
    piSessionsDir: join(home, "pi-sessions"),
    opencodeDbPath: ocPath,
    antigravityBrainDirs: [agyBrain],
    bbDbPath: bbPath,
    t3DbPath: t3Path,
  };
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("scanLocalSessions", () => {
  it("discovers all five synthetic sources with honest availability and subagentCount", () => {
    const scan = scanLocalSessions({ repos, roots });
    expect(scan.sources.pi.available).toBe(true);
    expect(scan.sources.pi.sessionCount).toBe(1);
    expect(scan.sources.opencode.available).toBe(true);
    expect(scan.sources.opencode.sessionCount).toBe(1);
    expect(scan.sources.antigravity.available).toBe(true);
    expect(scan.sources.antigravity.sessionCount).toBe(1);
    expect(scan.sources.bb.available).toBe(true);
    expect(scan.sources.bb.sessionCount).toBe(1);
    expect(scan.sources.t3.available).toBe(true);
    expect(scan.sources.t3.sessionCount).toBe(1);
    expect(scan.sessions).toHaveLength(5);
    expect(scan.sessions.every((s) => s.alreadyImported === false)).toBe(true);
    const pi = scan.sessions.find((s) => s.source === "pi")!;
    expect(pi.id).toBe("sess-pi-1");
    expect(pi.title).toContain(SYNTHETIC_TOKEN.slice(0, 6)); // scan previews are not redacted…
    const bb = scan.sessions.find((s) => s.source === "bb")!;
    expect(bb.subagentCount).toBe(2);
    expect(bb.subtitle).toBe("/work/demo");
    const t3 = scan.sessions.find((s) => s.source === "t3")!;
    expect(t3.subagentCount).toBe(2);
    expect(t3.subtitle).toBe("/work/noodlecup");
  });

  it("missing roots are honest empty statuses, never throws", () => {
    const scan = scanLocalSessions({
      repos,
      roots: {
        piSessionsDir: join(home, "nope"),
        opencodeDbPath: join(home, "nope.db"),
        antigravityBrainDirs: [join(home, "nope2")],
        bbDbPath: join(home, "nope-bb.db"),
        t3DbPath: join(home, "nope-t3.sqlite"),
      },
    });
    expect(scan.sources.pi).toEqual({ available: false, root: null, sessionCount: 0, truncated: false, error: null });
    expect(scan.sources.opencode.available).toBe(false);
    expect(scan.sources.antigravity.available).toBe(false);
    expect(scan.sources.bb.available).toBe(false);
    expect(scan.sources.t3.available).toBe(false);
    expect(scan.sessions).toEqual([]);
  });

  it("marks already-imported sessions", async () => {
    const first = await importSessions({ repos, roots, items: [{ source: "pi", id: "sess-pi-1" }], profileId });
    expect(first.imported).toBe(1);
    const scan = scanLocalSessions({ repos, roots, source: "pi" });
    expect(scan.sessions[0]!.alreadyImported).toBe(true);
  });
});

describe("importSessions", () => {
  it("imports a session into threads + thread_events with real timestamps and fork-mode defaults", async () => {
    const result = await importSessions({ repos, roots, items: [{ source: "antigravity", id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }], profileId });
    expect(result.imported).toBe(1);
    expect(result.failed).toBe(0);
    const thread = repos.threads.get(result.threadIds[0]!)!;
    expect(thread).not.toBeNull();
    expect(thread.title).toBe("hello antigravity");
    expect(thread.harnessSessionId).toBeNull();
    expect(thread.importKey).toBe("import:antigravity:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(repos.threadSessions.get(thread.id, profileId)).toBeNull();
    expect(thread.createdAt).toBe(Date.parse("2026-02-01T00:00:00Z"));
    expect(thread.updatedAt).toBe(thread.createdAt);
    // Imported history must not raise unread badges.
    expect(thread.lastReadAt).toBe(thread.updatedAt);
    const events = repos.threadEvents.listByThread(thread.id);
    expect(events.map((e) => e.type)).toEqual(["user_message"]);
    expect(events[0]!.createdAt).toBe(Date.parse("2026-02-01T00:00:00Z"));
  });

  it("is idempotent: re-importing skips without duplicates", async () => {
    const items = [{ source: "pi" as const, id: "sess-pi-1" }];
    const again = await importSessions({ repos, roots, items, profileId });
    expect(again.imported).toBe(0);
    expect(again.skippedAlreadyImported).toBe(1);
    const threads = repos.threads.list().filter((t) => t.importKey === "import:pi:sess-pi-1");
    expect(threads).toHaveLength(1);
  });

  it("redacts secret-shaped tokens in imported text", async () => {
    const result = await importSessions({ repos, roots, items: [{ source: "opencode", id: "ses_x" }], profileId });
    expect(result.imported).toBe(1);
    const events = repos.threadEvents.listByThread(result.threadIds[0]!);
    const allText = events.map((e) => e.payloadJson).join("\n");
    expect(allText).not.toContain(SYNTHETIC_TOKEN);
    // (opencode fixture has no sk- token; the pi import below proves redaction)
  });

  it("redacts credential-shaped content from Pi messages", async () => {
    // Fresh session id to avoid the dedupe skip from earlier tests.
    const piDir = join(home, "pi-sessions", "--home-demo--");
    writeFileSync(
      join(piDir, "2026-01-02T00-00-00-000Z_sess-pi-2.jsonl"),
      JSON.stringify({ type: "session", version: 3, id: "sess-pi-2", timestamp: "2026-01-02T00:00:00.000Z", cwd: "/home/demo" }) + "\n" +
      JSON.stringify({ type: "message", id: "m1", timestamp: "2026-01-02T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: `key is ${SYNTHETIC_TOKEN} ok` }], timestamp: "2026-01-02T00:00:01.000Z" } }),
    );
    const result = await importSessions({ repos, roots, items: [{ source: "pi", id: "sess-pi-2" }], profileId });
    expect(result.imported).toBe(1);
    const events = repos.threadEvents.listByThread(result.threadIds[0]!);
    const allText = events.map((e) => e.payloadJson).join("\n");
    expect(allText).not.toContain(SYNTHETIC_TOKEN);
    expect(allText).toContain("[REDACTED]");
  });

  it("rejects unknown session ids honestly", async () => {
    const result = await importSessions({ repos, roots, items: [{ source: "pi", id: "does-not-exist" }, { source: "opencode", id: "../../etc/passwd" }], profileId });
    expect(result.imported).toBe(0);
    expect(result.failed).toBe(2);
    expect(result.failures.every((f) => f.reason === "unknown session id")).toBe(true);
  });

  it("emits usage events only when the source had real numbers", async () => {
    const piDir = join(home, "pi-sessions", "--home-demo--");
    writeFileSync(
      join(piDir, "2026-01-03T00-00-00-000Z_sess-pi-3.jsonl"),
      [
        JSON.stringify({ type: "session", version: 3, id: "sess-pi-3", timestamp: "2026-01-03T00:00:00.000Z", cwd: "/home/demo" }),
        JSON.stringify({ type: "message", id: "m1", timestamp: "2026-01-03T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: "2026-01-03T00:00:01.000Z" } }),
        JSON.stringify({ type: "message", id: "m2", timestamp: "2026-01-03T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "hello" }], timestamp: "2026-01-03T00:00:02.000Z" } }), // no usage at all
      ].join("\n"),
    );
    const result = await importSessions({ repos, roots, items: [{ source: "pi", id: "sess-pi-3" }], profileId });
    const events = repos.threadEvents.listByThread(result.threadIds[0]!);
    expect(events.some((e) => e.type === "usage")).toBe(false);
  });

  it("fails all items when the profile does not exist", async () => {
    const result = await importSessions({ repos, roots, items: [{ source: "pi", id: "sess-pi-1" }], profileId: "no-such-profile" });
    expect(result.failed).toBe(1);
    expect(result.failures[0]!.reason).toBe("profile not found");
  });

  it("redacts secrets in read-only previews and rejects traversal/unknown ids", () => {
    const preview = previewLocalSession({ repos, roots, source: "pi", id: "sess-pi-1" });
    expect(preview).not.toBeNull();
    const text = preview!.messages.map((m) => m.text).join("\n");
    expect(text).not.toContain(SYNTHETIC_TOKEN);
    expect(text).toContain("[REDACTED]");

    expect(previewLocalSession({ repos, roots, source: "pi", id: "../../etc/passwd" })).toBeNull();
    expect(previewLocalSession({ repos, roots, source: "antigravity", id: "does-not-exist" })).toBeNull();
  });

  it("marks source truncated when discovery exceeds limit", () => {
    const scan = scanLocalSessions({ repos, roots, source: "pi", limit: 1 });
    expect(scan.sources.pi.truncated).toBe(true);
    expect(scan.sources.pi.sessionCount).toBe(1);
  });

  it("recursively clones bb thread tree in fork mode with handoff readiness and secret redaction", async () => {
    const preview = previewLocalSession({ repos, roots, source: "bb", id: "bb_root" });
    expect(preview).not.toBeNull();
    expect(preview!.children.map((c) => [c.id, c.depth])).toEqual([
      ["bb_child", 1],
      ["bb_grandchild", 2],
    ]);
    expect(preview!.messages.map((m) => m.text).join("\n")).not.toContain("sk-secret1234567890");

    const res = await importSessions({
      repos,
      roots,
      items: [{ source: "bb", id: "bb_root" }],
      profileId,
      includeSubagents: true,
      forkMode: true,
    });
    expect(res.imported).toBe(3);
    expect(res.subagentThreadIds).toHaveLength(2);
    const root = repos.threads.get(res.threadIds[0]!)!;
    expect(root.harnessSessionId).toBeNull();
    expect(root.importKey).toBe("import:bb:bb_root");
    expect(repos.threadSessions.get(root.id, profileId)).toBeNull();
    const forkMeta = JSON.parse(root.forkSourceJson ?? "{}") as { source: string; childCount: number; forkMode: boolean };
    expect(forkMeta).toMatchObject({ source: "bb", childCount: 2, forkMode: true });

    const children = repos.threads.listChildren(root.id);
    expect(children).toHaveLength(1);
    expect(children[0]!.importKey).toBe("import:bb:bb_child");
    const grandchildren = repos.threads.listChildren(children[0]!.id);
    expect(grandchildren).toHaveLength(1);
    expect(grandchildren[0]!.importKey).toBe("import:bb:bb_grandchild");

    const events = repos.threadEvents.listByThread(root.id);
    const allText = events.map((e) => e.payloadJson).join("\n");
    expect(allText).not.toContain("sk-secret1234567890");
    expect(allText).toContain("[REDACTED]");
    expect(allText).toContain("Cloned 2 subagent threads from bb");
    expect(allText).toContain(`noodlecup-thread://${children[0]!.id}`);

    // Handoff readiness: next user turn sees prior assistant turns under actorId !== profileId
    const handoff = buildHandoffPrompt(events);
    expect(handoff).toContain("Feature X is ready!");
    expect(events.some((e) => e.type === "assistant_message" && e.actorId !== profileId)).toBe(true);

    // Idempotent re-import skips root AND already-imported children cleanly
    const again = await importSessions({ repos, roots, items: [{ source: "bb", id: "bb_root" }], profileId });
    expect(again.imported).toBe(0);
    expect(again.backfilledSubagents).toBe(0);
    expect(again.skippedAlreadyImported).toBe(3);
  });

  it("recursively clones T3 Code thread tree in fork mode with handoff readiness and secret redaction", async () => {
    const preview = previewLocalSession({ repos, roots, source: "t3", id: "t3_root" });
    expect(preview).not.toBeNull();
    expect(preview!.children.map((c) => [c.id, c.depth])).toEqual([
      ["t3_child", 1],
      ["t3_grand", 2],
    ]);

    const res = await importSessions({
      repos,
      roots,
      items: [{ source: "t3", id: "t3_root" }],
      profileId,
      includeSubagents: true,
      forkMode: true,
    });
    expect(res.imported).toBe(3);
    expect(res.subagentThreadIds).toHaveLength(2);
    const root = repos.threads.get(res.threadIds[0]!)!;
    expect(root.harnessSessionId).toBeNull();
    expect(root.importKey).toBe("import:t3:t3_root");
    expect(repos.threadSessions.get(root.id, profileId)).toBeNull();

    const children = repos.threads.listChildren(root.id);
    expect(children).toHaveLength(1);
    const grandchildren = repos.threads.listChildren(children[0]!.id);
    expect(grandchildren).toHaveLength(1);

    const events = repos.threadEvents.listByThread(root.id);
    const allText = events.map((e) => e.payloadJson).join("\n");
    expect(allText).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(allText).toContain("Cloned 2 subagent threads from t3");

    const handoff = buildHandoffPrompt(events);
    expect(handoff).toContain("delegating schema audit");
    expect(events.some((e) => e.type === "assistant_message" && e.actorId !== profileId)).toBe(true);
  });

  it("backfills missing subagents when root already exists from a partial import", async () => {
    const db2 = openDb(join(home, "backfill.db"));
    const repos2 = createRepositories(db2);
    const p2 = repos2.profiles.create({ harnessId: "mock", name: "Backfill", authMethod: "api_key" });

    // Simulate a crashed partial import: root exists with 0 children.
    const existingRoot = repos2.threads.createImported({
      title: "Build feature X",
      harnessSessionId: null,
      importKey: "import:bb:bb_root",
      profileId: p2.id,
      createdAt: 1000,
      updatedAt: 5000,
    });
    expect(repos2.threads.listChildren(existingRoot.id)).toHaveLength(0);

    const res = await importSessions({
      repos: repos2,
      roots,
      items: [{ source: "bb", id: "bb_root" }],
      profileId: p2.id,
      includeSubagents: true,
      forkMode: true,
    });
    expect(res.skippedAlreadyImported).toBe(1);
    expect(res.backfilledSubagents).toBe(2);
    expect(res.imported).toBe(2);
    expect(res.threadIds).toHaveLength(0);
    expect(res.subagentThreadIds).toHaveLength(2);
    expect(repos2.threads.list().filter((t) => t.importKey === "import:bb:bb_root")).toHaveLength(1);
    expect(repos2.threads.listChildren(existingRoot.id)).toHaveLength(1);
    expect(repos2.threadEvents.hasEventContaining(existingRoot.id, "Backfilled 2 subagent threads from bb")).toBe(true);
    db2.close();
  });

  it("re-syncs an incomplete import losslessly without duplicating the thread or losing post-import turns", async () => {
    const db3 = openDb(join(home, "resync.db"));
    const repos3 = createRepositories(db3);
    const p3 = repos3.profiles.create({ harnessId: "mock", name: "Resync", authMethod: "api_key" });

    // Simulate an earlier import made while the source was incomplete: only a
    // partial user/assistant slice was persisted, plus a real importedAt stamp.
    const importedAt = Date.now();
    const existing = repos3.threads.createImported({
      title: "Build feature X",
      harnessSessionId: null,
      importKey: "import:bb:bb_root",
      forkSourceJson: JSON.stringify({ source: "bb", externalId: "bb_root", importedAt }),
      profileId: p3.id,
      createdAt: 1000,
      updatedAt: 5000,
    });
    repos3.threadEvents.appendImportedBatch(existing.id, "local-user", [
      { createdAt: 1000, event: { type: "user_message", text: "Please build feature X" } },
      { createdAt: 1300, event: { type: "assistant_message", text: "Old partial answer" } },
    ]);
    // Real post-import live activity appended after the import stamp.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const liveUser = repos3.threadEvents.append(existing.id, "local-user", {
      type: "user_message",
      text: "follow-up after import",
    });
    const liveAssistant = repos3.threadEvents.append(existing.id, "local-user", {
      type: "assistant_message",
      text: "live reply after import",
    });

    const res = await importSessions({
      repos: repos3,
      roots,
      items: [{ source: "bb", id: "bb_root" }],
      profileId: p3.id,
      includeSubagents: true,
      forkMode: true,
    });
    // The thread is repaired in place — never duplicated; its two missing
    // subagent children are backfilled as usual.
    expect(res.skippedAlreadyImported).toBe(1);
    expect(res.imported).toBe(2);
    expect(res.subagentThreadIds).toHaveLength(2);
    expect(res.repairedImports).toBe(1);
    expect(res.repairedEvents).toBe(5); // user, thinking, tool_call, tool_result, assistant
    expect(res.threadIds).toHaveLength(0);
    expect(repos3.threads.list().filter((t) => t.importKey === "import:bb:bb_root")).toHaveLength(1);

    const rows = repos3.threadEvents.listByThread(existing.id);
    // Fresh lossless history (5) + preserved post-import live events (2)
    // + the freshly backfilled subagent summary link, contiguous seq.
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const types = rows.map((r) => r.type);
    expect(types.slice(0, 5)).toEqual(["user_message", "thinking", "tool_call", "tool_result", "assistant_message"]);
    expect(JSON.parse(rows[3]!.payloadJson)).toMatchObject({ toolCallId: "c1", name: "command: pnpm test", output: "ok" });
    expect(JSON.parse(rows[4]!.payloadJson)).toEqual({ type: "assistant_message", text: "Feature X is ready!" });
    // Post-import live turns survive the replace verbatim (same ids, after fresh history).
    expect(rows[5]!.id).toBe(liveUser.id);
    expect(JSON.parse(rows[5]!.payloadJson)).toEqual({ type: "user_message", text: "follow-up after import" });
    expect(rows[6]!.id).toBe(liveAssistant.id);
    expect(JSON.parse(rows[6]!.payloadJson)).toEqual({ type: "assistant_message", text: "live reply after import" });
    expect(JSON.parse(rows[7]!.payloadJson)).toMatchObject({ text: expect.stringContaining("Backfilled 2 subagent threads from bb") });

    // A second identical re-import is a true no-op (fingerprint matches).
    const res2 = await importSessions({
      repos: repos3,
      roots,
      items: [{ source: "bb", id: "bb_root" }],
      profileId: p3.id,
      includeSubagents: true,
      forkMode: true,
    });
    expect(res2.skippedAlreadyImported).toBe(3); // root + 2 already-imported children
    expect(res2.repairedImports).toBe(0);
    expect(repos3.threadEvents.listByThread(existing.id)).toHaveLength(8);
    db3.close();
  });

  it("imports a 10,000+ event parent + 9-child bb tree quickly and yields to the event loop", async () => {
    const bigBbPath = join(home, "bb-large.db");
    writeSyntheticLargeBbDb(bigBbPath, {
      rootEventCount: 10_000,
      childCount: 9,
      childEventCount: 200,
      oversizedOutputChars: 50_000,
    });
    const dbBig = openDb(join(home, "big-target.db"));
    const reposBig = createRepositories(dbBig);
    const pBig = reposBig.profiles.create({ harnessId: "mock", name: "Stress", authMethod: "api_key" });

    let timerTicks = 0;
    const interval = setInterval(() => {
      timerTicks += 1;
    }, 0);
    const started = Date.now();
    const res = await importSessions({
      repos: reposBig,
      roots: { ...roots, bbDbPath: bigBbPath },
      items: [{ source: "bb", id: "bb_big_root" }],
      profileId: pBig.id,
      includeSubagents: true,
      forkMode: true,
    });
    const elapsedMs = Date.now() - started;
    clearInterval(interval);

    expect(res.imported).toBe(10);
    expect(res.subagentThreadIds).toHaveLength(9);
    expect(res.failed).toBe(0);
    expect(timerTicks).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(30_000);

    const rootId = res.threadIds[0]!;
    expect(reposBig.threadEvents.countByThread(rootId)).toBeGreaterThan(10_000);
    const subagents = reposBig.threads.listSubagentsWithCounts(rootId);
    expect(subagents.subagents).toHaveLength(9);
    dbBig.close();
  });

  it("coexists safely with live-spawned subagents under a forked BB parent across lossless re-sync", async () => {
    const dbCo = openDb(join(home, "coexist.db"));
    try {
      const reposCo = createRepositories(dbCo);
      const prof = reposCo.profiles.create({ harnessId: "mock", name: "Coexist", authMethod: "api_key" });
      reposCo.profiles.patch(prof.id, { status: "ready" });

      // 1. Import BB parent + imported children -> originKind="import", notifyParent="off", zero wake-ups.
      const imported = await importSessions({
        repos: reposCo,
        roots,
        items: [{ source: "bb", id: "bb_root" }],
        profileId: prof.id,
        includeSubagents: true,
        forkMode: true,
      });
      const rootId = imported.threadIds[0]!;
      const importedRoot = reposCo.threads.get(rootId)!;
      expect(importedRoot.originKind).toBe("import");
      expect(importedRoot.notifyParent).toBe("off");
      for (const childId of imported.subagentThreadIds) {
        const c = reposCo.threads.get(childId)!;
        expect(c.originKind).toBe("import");
        expect(c.notifyParent).toBe("off");
      }

      const wakeCalls: string[] = [];
      const driver: SubagentSessionDriver = {
        sendMessage: async (threadId, text, opts) => {
          if (opts?.skipUserMessage) wakeCalls.push(`${threadId}:${text}`);
          reposCo.threads.patch(threadId, { status: threadId === rootId ? "idle" : "running" });
        },
        cancel: async () => {},
        isRunning: (threadId) => reposCo.threads.get(threadId)?.status === "running",
      };
      const svc = new SubagentService(reposCo, driver);

      // Imported child settling produces zero wake-ups.
      const firstImportedChild = reposCo.threads.get(imported.subagentThreadIds[0]!)!;
      await svc.handleTurnSettled(firstImportedChild, { status: "idle", lastAssistantText: "historical" });
      expect(wakeCalls).toHaveLength(0);

      // 2. Spawn live subagent under the forked parent.
      const spawned = await svc.spawnSubagent({
        task: "Run live verification",
        parentThreadId: rootId,
      });
      expect(spawned.thread.originKind).toBe("spawn");
      expect(spawned.thread.importKey).toBeNull();
      expect(spawned.thread.forkSourceJson).toBeNull();
      expect(spawned.thread.notifyParent).toBe("auto");
      expect(spawned.thread.parentThreadId).toBe(rootId);

      // Completing the live child wakes the forked parent once and appends a notice event.
      await new Promise((r) => setTimeout(r, 5));
      await svc.handleTurnSettled(reposCo.threads.get(spawned.thread.id)!, {
        status: "idle",
        lastAssistantText: "Live check green.",
      });
      expect(wakeCalls).toHaveLength(1);
      expect(wakeCalls[0]).toContain(`noodlecup-thread://${spawned.thread.id}`);
      const noticeBefore = reposCo.threadEvents
        .listByThread(rootId)
        .find((e) => e.type === "status" && e.payloadJson.includes(spawned.thread.id));
      expect(noticeBefore).toBeTruthy();

      // 3. Re-sync / lossless repair of the forked parent preserves the live child and completion notice verbatim.
      const resync = await importSessions({
        repos: reposCo,
        roots,
        items: [{ source: "bb", id: "bb_root" }],
        profileId: prof.id,
        includeSubagents: true,
        forkMode: true,
      });
      expect(resync.skippedAlreadyImported).toBeGreaterThanOrEqual(1);
      const preservedChild = reposCo.threads.get(spawned.thread.id);
      expect(preservedChild).toBeTruthy();
      expect(preservedChild!.originKind).toBe("spawn");
      expect(preservedChild!.importKey).toBeNull();
      const noticeAfter = reposCo.threadEvents
        .listByThread(rootId)
        .find((e) => e.id === noticeBefore!.id);
      expect(noticeAfter).toBeTruthy();
      expect(noticeAfter!.payloadJson).toBe(noticeBefore!.payloadJson);
    } finally {
      dbCo.close();
    }
  });
});
