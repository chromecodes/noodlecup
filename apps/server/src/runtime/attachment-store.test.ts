import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import {
  AttachmentError,
  AttachmentStore,
  MAX_ATTACHMENT_BYTES,
  decodeBase64,
  formatAttachmentContext,
  normalizeAllowedMime,
  validateAttachmentName,
} from "./attachment-store.js";

const dirs: string[] = [];
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "nc-att-"));
  dirs.push(dir);
  const db = openDb(join(dir, "test.db"));
  const repos = createRepositories(db);
  const project = repos.projects.create({ name: "P", rootPath: dir });
  const profile = repos.profiles.create({ harnessId: "mock", name: "M", authMethod: "api_key" });
  const thread = repos.threads.create({ projectId: project.id, profileId: profile.id, title: "T" });
  const store = new AttachmentStore(repos, { home: dir });
  return { dir, db, repos, profile, thread, store };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("attachment MIME/name/base64 validation", () => {
  it("accepts the allowlist and normalizes parameters to lowercase base type", () => {
    expect(normalizeAllowedMime("Image/PNG; charset=utf-8")).toBe("image/png");
    expect(normalizeAllowedMime("text/plain")).toBe("text/plain");
    expect(normalizeAllowedMime("application/pdf")).toBe("application/pdf");
    expect(normalizeAllowedMime("application/json")).toBe("application/json");
  });

  it("rejects unsupported and header-breaking MIME types", () => {
    for (const mime of [
      "application/x-msdownload",
      "application/octet-stream",
      "image/png\r\nX-Injected: 1",
      "image/",
      "/png",
      "",
    ]) {
      expect(() => normalizeAllowedMime(mime)).toThrow(AttachmentError);
    }
  });

  it("rejects path-like/invalid attachment names", () => {
    expect(validateAttachmentName("report.pdf")).toBe("report.pdf");
    for (const name of ["../evil", "a/b", "a\\b", "", ".", "..", "bad\nname"]) {
      expect(() => validateAttachmentName(name)).toThrow(AttachmentError);
    }
  });

  it("decodeBase64 handles valid input and rejects invalid/oversized payloads", () => {
    expect(decodeBase64(Buffer.from("hello").toString("base64")).toString("utf8")).toBe("hello");
    expect(decodeBase64("aGVsbG8").toString("utf8")).toBe("hello");
    expect(decodeBase64("").length).toBe(0);
    expect(() => decodeBase64("!!!not-base64!!!")).toThrow(AttachmentError);
    // Oversized payload is rejected before decoding.
    try {
      decodeBase64("A".repeat(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 100));
      throw new Error("expected reject");
    } catch (e) {
      expect(e).toBeInstanceOf(AttachmentError);
      expect((e as AttachmentError).statusCode).toBe(413);
    }
  });
});

describe("AttachmentStore lifecycle", () => {
  it("stores under home/attachments/<threadId>, lists metadata with URL, reads and deletes", () => {
    const { dir, repos, thread, store } = setup();
    const bytes = Buffer.from("hello attachment world");
    const rec = store.create(thread.id, {
      name: "notes.txt",
      mimeType: "text/plain; charset=utf-8",
      dataBase64: bytes.toString("base64"),
    });
    expect(rec).toMatchObject({
      threadId: thread.id,
      actorId: "local-user",
      name: "notes.txt",
      mimeType: "text/plain",
      size: bytes.length,
      kind: "file",
      url: `/api/threads/${thread.id}/attachments/${rec.id}`,
    });
    const storageName = repos.threadAttachments.storageName(rec.id);
    expect(storageName).toMatch(/^[0-9a-f]{32}$/);
    const storedPath = join(dir, "attachments", thread.id, storageName!);
    expect(existsSync(storedPath)).toBe(true);
    expect(readFileSync(storedPath).toString("utf8")).toBe("hello attachment world");

    expect(store.list(thread.id)).toEqual([rec]);
    expect(store.list("other-thread")).toEqual([]);
    const read = store.readFile(thread.id, rec.id);
    expect(read?.buffer.toString("utf8")).toBe("hello attachment world");
    expect(read?.record.id).toBe(rec.id);
    expect(store.readFile("other-thread", rec.id)).toBeNull();
    expect(store.readFile(thread.id, "missing-id")).toBeNull();

    const resolved = store.resolveForMessage(thread.id, [rec.id]);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      id: rec.id,
      path: storedPath,
      name: "notes.txt",
      mimeType: "text/plain",
      kind: "file",
      size: bytes.length,
    });
    const context = formatAttachmentContext(resolved);
    expect(context).toContain(storedPath);
    expect(context).toContain("notes.txt");
    expect(context).toContain("text/plain");
    expect(() => store.resolveForMessage(thread.id, ["missing"])).toThrow(AttachmentError);

    const image = store.create(thread.id, {
      name: "pic.png",
      mimeType: "image/png",
      dataBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
    });
    expect(image.kind).toBe("image");

    store.deleteThreadAttachments(thread.id);
    expect(repos.threadAttachments.listByThread(thread.id)).toEqual([]);
    expect(existsSync(storedPath)).toBe(false);
    expect(existsSync(join(dir, "attachments", thread.id))).toBe(false);
  });

  it("returns 404 for unknown thread, 413 for oversized body, 400 for bad MIME/base64", () => {
    const { store, thread } = setup();
    const expectCode = (fn: () => unknown, code: number) => {
      try {
        fn();
        throw new Error("expected throw");
      } catch (e) {
        expect(e).toBeInstanceOf(AttachmentError);
        expect((e as AttachmentError).statusCode).toBe(code);
      }
    };
    expectCode(() => store.create("missing", { name: "a.txt", mimeType: "text/plain", dataBase64: "YQ==" }), 404);
    expectCode(() => store.create(thread.id, { name: "a.txt", mimeType: "application/zip", dataBase64: "YQ==" }), 400);
    expectCode(() => store.create(thread.id, { name: "a.txt", mimeType: "text/plain", dataBase64: "!!!" }), 400);
    expectCode(() => store.create(thread.id, { name: "../a.txt", mimeType: "text/plain", dataBase64: "YQ==" }), 400);
    const tooBig = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64");
    expectCode(() => store.create(thread.id, { name: "big.bin", mimeType: "text/plain", dataBase64: tooBig }), 413);
  });

  it("blocks symlink escapes from the stored path via realpath containment", () => {
    const { dir, repos, thread, store } = setup();
    const rec = store.create(thread.id, {
      name: "secret.txt",
      mimeType: "text/plain",
      dataBase64: Buffer.from("inside").toString("base64"),
    });
    const storageName = repos.threadAttachments.storageName(rec.id)!;
    const storedPath = join(dir, "attachments", thread.id, storageName);
    const outside = join(dir, "outside-secret.txt");
    writeFileSync(outside, "outside secret");
    rmSync(storedPath);
    symlinkSync(outside, storedPath);
    expect(store.resolveFile(thread.id, rec.id)).toBeNull();
    expect(store.readFile(thread.id, rec.id)).toBeNull();
    let failed = false;
    try {
      store.resolveForMessage(thread.id, [rec.id]);
    } catch (e) {
      failed = e instanceof AttachmentError;
    }
    expect(failed).toBe(true);
  });
});
