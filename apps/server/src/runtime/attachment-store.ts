import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve, sep } from "node:path";
import type { AttachmentRecord, MessageAttachment } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export class AttachmentError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

/** Normalize and check the MIME allowlist: image/*, text/*, application/pdf, application/json. */
export function normalizeAllowedMime(raw: string): string {
  const base = String(raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  // Strict type/subtype token so nothing header-breaking can reach Content-Type.
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]{0,127}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/.test(base)) {
    throw new AttachmentError(400, "unsupported attachment MIME type");
  }
  const allowed =
    base.startsWith("image/") ||
    base.startsWith("text/") ||
    base === "application/pdf" ||
    base === "application/json";
  if (!allowed) {
    throw new AttachmentError(400, "unsupported attachment MIME type");
  }
  return base;
}

/** Validate a user-supplied attachment name (no paths, controls, or header-breaking chars). */
export function validateAttachmentName(raw: string): string {
  const name = String(raw ?? "").trim();
  if (!name || name.length > 255) throw new AttachmentError(400, "invalid attachment name");
  if (name === "." || name === "..") throw new AttachmentError(400, "invalid attachment name");
  if (/[/\\\u0000-\u001f\u007f]/.test(name)) throw new AttachmentError(400, "invalid attachment name");
  return name;
}

/** Strict-ish base64 decode with optional whitespace and missing padding tolerance. */
export function decodeBase64(data: string): Buffer {
  if (typeof data !== "string") throw new AttachmentError(400, "invalid base64 payload");
  let cleaned = data.replace(/\s+/g, "");
  if (cleaned.length === 0) return Buffer.alloc(0);
  // Reject obviously oversized payloads before allocating decoded bytes.
  if (cleaned.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4) {
    throw new AttachmentError(413, `attachment exceeds ${MAX_ATTACHMENT_BYTES} byte limit`);
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) throw new AttachmentError(400, "invalid base64 payload");
  const rem = cleaned.length % 4;
  if (rem === 1) throw new AttachmentError(400, "invalid base64 payload");
  if (rem > 0) cleaned += "=".repeat(4 - rem);
  const buf = Buffer.from(cleaned, "base64");
  return buf;
}

function assertSafeSegment(segment: string, label: string): void {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(segment)
  ) {
    throw new AttachmentError(400, `invalid ${label}`);
  }
}

export interface ResolvedAttachment extends MessageAttachment {
  size: number;
}

/**
 * Disk-backed attachment store: metadata in SQLite (`thread_attachments`),
 * bytes under `<NOODLECUP_HOME>/attachments/<threadId>/<random hex>`.
 */
export class AttachmentStore {
  private readonly attachmentsRoot: string;

  constructor(private readonly repos: Repositories, opts: { home: string }) {
    this.attachmentsRoot = resolve(opts.home, "attachments");
  }

  private threadDir(threadId: string): string {
    assertSafeSegment(threadId, "thread id");
    const dir = resolve(this.attachmentsRoot, threadId);
    if (dir !== this.attachmentsRoot && !dir.startsWith(this.attachmentsRoot + sep)) {
      throw new AttachmentError(400, "invalid thread id");
    }
    return dir;
  }

  create(threadId: string, input: { name: string; mimeType: string; dataBase64: string; actorId?: string }): AttachmentRecord {
    if (!this.repos.threads.get(threadId)) throw new AttachmentError(404, "thread not found");
    const name = validateAttachmentName(input.name);
    const mimeType = normalizeAllowedMime(input.mimeType);
    const buffer = decodeBase64(input.dataBase64);
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new AttachmentError(413, `attachment exceeds ${MAX_ATTACHMENT_BYTES} byte limit`);
    }
    const dir = this.threadDir(threadId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const storageName = randomBytes(16).toString("hex");
    const absPath = resolve(dir, storageName);
    if (!absPath.startsWith(dir + sep)) throw new AttachmentError(400, "invalid storage path");
    writeFileSync(absPath, buffer, { mode: 0o600, flag: "wx" });
    try {
      return this.repos.threadAttachments.create({
        threadId,
        actorId: input.actorId,
        name,
        mimeType,
        size: buffer.length,
        kind: mimeType.startsWith("image/") ? "image" : "file",
        storageName,
      });
    } catch (e) {
      try { rmSync(absPath, { force: true }); } catch { /* best-effort rollback */ }
      throw e;
    }
  }

  list(threadId: string): AttachmentRecord[] {
    return this.repos.threadAttachments.listByThread(threadId);
  }

  /**
   * Resolve an attachment to its on-disk path with realpath containment guard.
   * Returns null when the record is missing/not owned by the thread or the file
   * is gone/escaped the attachment root.
   */
  resolveFile(threadId: string, attId: string): { record: AttachmentRecord; absPath: string } | null {
    const record = this.repos.threadAttachments.get(attId);
    if (!record || record.threadId !== threadId) return null;
    const storageName = this.repos.threadAttachments.storageName(attId);
    if (!storageName) return null;
    if (
      basename(storageName) !== storageName ||
      storageName === "." ||
      storageName === ".." ||
      storageName.includes("/") ||
      storageName.includes("\\")
    ) {
      return null;
    }
    let dir: string;
    try {
      dir = this.threadDir(threadId);
    } catch {
      return null;
    }
    const candidate = resolve(dir, storageName);
    if (!candidate.startsWith(dir + sep)) return null;
    try {
      const realDir = realpathSync(dir);
      const realFile = realpathSync(candidate);
      if (!realFile.startsWith(realDir + sep)) return null;
      const st = statSync(realFile);
      if (!st.isFile()) return null;
      return { record, absPath: realFile };
    } catch {
      return null;
    }
  }

  readFile(threadId: string, attId: string): { record: AttachmentRecord; buffer: Buffer } | null {
    const resolved = this.resolveFile(threadId, attId);
    if (!resolved) return null;
    try {
      return { record: resolved.record, buffer: readFileSync(resolved.absPath) };
    } catch {
      return null;
    }
  }

  /**
   * Resolve attachment ids for a message: exact local path + metadata for the
   * harness prompt, and structural MessageAttachment objects for bridge seams.
   */
  resolveForMessage(threadId: string, attachmentIds: string[] | undefined): ResolvedAttachment[] {
    if (!attachmentIds || attachmentIds.length === 0) return [];
    const out: ResolvedAttachment[] = [];
    for (const id of attachmentIds) {
      const resolved = this.resolveFile(threadId, id);
      if (!resolved) throw new AttachmentError(400, `attachment not found: ${id}`);
      const r = resolved.record;
      out.push({
        id: r.id,
        path: resolved.absPath,
        name: r.name,
        mimeType: r.mimeType,
        kind: r.kind,
        size: r.size,
      } as ResolvedAttachment & { id: string });
    }
    return out;
  }

  /** Remove all attachment rows + files for one thread (for thread/project/profile deletes). */
  deleteThreadAttachments(threadId: string): void {
    const records = this.repos.threadAttachments.listByThread(threadId);
    for (const r of records) {
      try {
        const resolved = this.resolveFile(threadId, r.id);
        if (resolved) rmSync(resolved.absPath, { force: true });
      } catch { /* best-effort */ }
      try { this.repos.threadAttachments.delete(r.id); } catch { /* cascade may already remove */ }
    }
    try {
      const dir = this.threadDir(threadId);
      if (existsSync(dir)) {
        const realRoot = existsSync(this.attachmentsRoot) ? realpathSync(this.attachmentsRoot) : this.attachmentsRoot;
        const realDir = realpathSync(dir);
        if (realDir === this.attachmentsRoot || realDir.startsWith(realRoot + sep)) {
          rmSync(realDir, { recursive: true, force: true });
        }
      }
    } catch { /* missing/already gone */ }
  }
}

/** Format attachment summary lines appended to a user message so agents can read files. */
export function formatAttachmentContext(attachments: ResolvedAttachment[]): string {
  if (attachments.length === 0) return "";
  const lines = attachments.map(
    (a) => `- ${a.name} (${a.mimeType}, ${a.size} bytes, ${a.kind}): ${a.path}`,
  );
  return `\n\nAttachments (read these exact local files):\n${lines.join("\n")}`;
}

/** Safe open helper retained for tests that want the raw descriptor behavior. */
export function readAttachmentBuffer(path: string): Buffer {
  return readFileSync(path);
}
