import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Repositories } from "@noodlecup/db";
import { ManagedCdpDriver } from "@noodlecup/browser";
import type { ThreadEventRecord } from "@noodlecup/domain";

export const HTML_ARTIFACT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-ancestors 'self'";

export const HTML_ARTIFACT_MAX_BYTES = 512 * 1024;
export const ARTIFACT_ID_RE = /^art_[a-f0-9]{24}$/;

export type ArtifactErrorCode = "invalid_input" | "too_large" | "not_found" | "render_failed" | "render_unavailable";

export class ArtifactError extends Error {
  constructor(
    public readonly code: ArtifactErrorCode,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ArtifactError";
  }
}

export interface ArtifactMeta {
  id: string;
  title: string;
  createdAt: number;
  heightPx: number | null;
  widthPx: number | null;
  sizeBytes: number;
  imageAvailable: boolean;
  threadId: string | null;
}

export interface ArtifactRenderInput {
  html: string;
  width: number;
  height: number;
  fullPage: boolean;
  allowExternal: boolean;
}

export interface ArtifactRenderResult {
  ok: boolean;
  pngBase64?: string;
  width?: number;
  height?: number;
  error?: string;
  available?: boolean;
}

export type ArtifactRenderer = (input: ArtifactRenderInput) => Promise<ArtifactRenderResult>;

export interface ArtifactStoreOptions {
  repos: Repositories;
  home: string;
  /** Injectable renderer (tests never launch Chromium). */
  renderer?: ArtifactRenderer;
  /** Called after an `html_artifact` thread event is appended (WS broadcast). */
  onThreadEvent?: (record: ThreadEventRecord) => void;
}

export interface CreateArtifactInput {
  html: string;
  title?: string;
  heightPx?: number;
  threadId?: string | null;
  emitEvent?: boolean;
}

export interface RenderArtifactInput {
  artifactId?: string;
  html?: string;
  width?: number;
  height?: number;
  fullPage?: boolean;
  allowExternal?: boolean;
}

export interface HtmlRenderSummary {
  artifactId: string;
  title: string;
  url: string;
  width: number;
  height: number;
  mimeType: "image/png";
  bytes: number;
  fullPage: boolean;
}

function extractPngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Read a local HTML file with the same 512 KB + text-only bounds as artifacts. */
export async function readHtmlFileBounded(filePath: string, maxBytes = HTML_ARTIFACT_MAX_BYTES): Promise<string> {
  if (typeof filePath !== "string" || filePath.trim().length === 0 || filePath.includes("\u0000")) {
    throw new ArtifactError("invalid_input", 400, "filePath is required");
  }
  const abs = resolve(filePath);
  let st;
  try {
    st = await stat(abs);
  } catch {
    throw new ArtifactError("not_found", 404, "HTML file not found");
  }
  if (!st.isFile()) throw new ArtifactError("invalid_input", 400, "filePath must be a regular file");
  if (st.size > maxBytes) {
    throw new ArtifactError("too_large", 400, `HTML exceeds ${maxBytes} byte limit`);
  }
  const buf = await readFile(abs);
  if (buf.length > maxBytes) {
    throw new ArtifactError("too_large", 400, `HTML exceeds ${maxBytes} byte limit`);
  }
  if (buf.includes(0)) {
    throw new ArtifactError("invalid_input", 400, "HTML file must be UTF-8 text");
  }
  return buf.toString("utf8");
}

function defaultRenderer(home: string): ArtifactRenderer {
  return async (input) => {
    let server: ReturnType<typeof createServer> | null = null;
    let driver: ManagedCdpDriver | null = null;
    try {
      const htmlBuf = Buffer.from(input.html, "utf8");
      server = createServer((_req, res) => {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-length": String(htmlBuf.length),
          "cache-control": "no-store",
        });
        res.end(htmlBuf);
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        server!.once("error", rejectListen);
        server!.listen(0, "127.0.0.1", () => resolveListen());
      });
      const addr = server.address() as AddressInfo;
      driver = new ManagedCdpDriver({
        profileKey: "artifacts",
        profileDir: join(home, "artifacts", "profile"),
        headless: true,
        viewport: { width: input.width, height: input.height },
        policy: {
          allowLoopback: true,
          allowPrivateNetworks: false,
          permissionMode: "auto",
        },
      });
      await driver.open(`http://127.0.0.1:${addr.port}/`);
      const shot = await driver.screenshot({ fullPage: input.fullPage, format: "png", save: false });
      if (!shot.data) {
        return { ok: false, available: true, error: "browser produced an empty screenshot" };
      }
      const buf = Buffer.from(shot.data, "base64");
      const dims = extractPngSize(buf);
      return {
        ok: true,
        pngBase64: shot.data,
        width: dims?.width ?? input.width,
        height: dims?.height ?? input.height,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, available: false, error: `browser render unavailable: ${msg}` };
    } finally {
      try { await driver?.close(); } catch { /* noop */ }
      if (server) {
        await new Promise<void>((resolveClose) => {
          try { server!.close(() => resolveClose()); } catch { resolveClose(); }
        });
      }
    }
  };
}

/**
 * Immutable HTML artifact store (`<home>/artifacts/<id>.{html,json,png}`,
 * dir 0700 / files 0600). HTML is bounded at 512 KB and PII/secrets are never
 * stored by this service beyond the caller-provided HTML itself. Rendering is
 * honest: when Chromium is unavailable the caller gets an explicit error,
 * never a fabricated PNG.
 */
export class ArtifactStore {
  readonly home: string;
  private readonly repos: Repositories;
  private readonly artifactsDir: string;
  private readonly renderer: ArtifactRenderer;
  private readonly onThreadEvent: ((record: ThreadEventRecord) => void) | undefined;

  constructor(opts: ArtifactStoreOptions) {
    this.repos = opts.repos;
    this.home = opts.home;
    this.artifactsDir = join(opts.home, "artifacts");
    this.renderer = opts.renderer ?? defaultRenderer(opts.home);
    this.onThreadEvent = opts.onThreadEvent;
  }

  private htmlPath(id: string): string {
    return join(this.artifactsDir, `${id}.html`);
  }

  private jsonPath(id: string): string {
    return join(this.artifactsDir, `${id}.json`);
  }

  private pngPath(id: string): string {
    return join(this.artifactsDir, `${id}.png`);
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.artifactsDir, { recursive: true, mode: 0o700 });
  }

  private validateHtml(html: unknown): string {
    if (typeof html !== "string" || html.trim().length === 0) {
      throw new ArtifactError("invalid_input", 400, "html is required");
    }
    if (Buffer.byteLength(html, "utf8") > HTML_ARTIFACT_MAX_BYTES) {
      throw new ArtifactError("too_large", 400, `HTML exceeds ${HTML_ARTIFACT_MAX_BYTES} byte limit`);
    }
    return html;
  }

  private parseMeta(raw: unknown): ArtifactMeta | null {
    if (typeof raw !== "object" || raw === null) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== "string" || !ARTIFACT_ID_RE.test(obj.id)) return null;
    return {
      id: obj.id,
      title: typeof obj.title === "string" && obj.title.length > 0 ? obj.title : "HTML preview",
      createdAt: typeof obj.createdAt === "number" ? obj.createdAt : 0,
      heightPx: typeof obj.heightPx === "number" && Number.isFinite(obj.heightPx) ? obj.heightPx : null,
      widthPx: typeof obj.widthPx === "number" && Number.isFinite(obj.widthPx) ? obj.widthPx : null,
      sizeBytes: typeof obj.sizeBytes === "number" ? obj.sizeBytes : 0,
      imageAvailable: obj.imageAvailable === true,
      threadId: typeof obj.threadId === "string" ? obj.threadId : null,
    };
  }

  private async writeMeta(meta: ArtifactMeta): Promise<void> {
    await writeFile(this.jsonPath(meta.id), JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
  }

  async meta(id: string): Promise<ArtifactMeta | null> {
    if (!ARTIFACT_ID_RE.test(id)) return null;
    try {
      return this.parseMeta(JSON.parse(await readFile(this.jsonPath(id), "utf8")));
    } catch {
      return null;
    }
  }

  async readHtml(id: string): Promise<{ meta: ArtifactMeta; html: string } | null> {
    const meta = await this.meta(id);
    if (!meta) return null;
    try {
      const html = await readFile(this.htmlPath(id), "utf8");
      return { meta, html };
    } catch {
      return null;
    }
  }

  async readImage(id: string): Promise<{ meta: ArtifactMeta; png: Buffer } | null> {
    const meta = await this.meta(id);
    if (!meta) return null;
    try {
      const png = await readFile(this.pngPath(id));
      return { meta, png };
    } catch {
      return null;
    }
  }

  async createFromHtml(input: CreateArtifactInput): Promise<ArtifactMeta> {
    const html = this.validateHtml(input.html);
    await this.ensureDir();
    const id = `art_${randomBytes(12).toString("hex")}`;
    const nowMs = Date.now();
    const title =
      typeof input.title === "string" && input.title.trim().length > 0
        ? input.title.trim().slice(0, 200)
        : "HTML preview";
    const heightPx =
      typeof input.heightPx === "number" && Number.isFinite(input.heightPx)
        ? Math.min(20_000, Math.max(60, Math.round(input.heightPx)))
        : null;
    const threadId = typeof input.threadId === "string" && input.threadId.length > 0 ? input.threadId : null;
    const buf = Buffer.from(html, "utf8");
    await writeFile(this.htmlPath(id), buf, { mode: 0o600 });
    const meta: ArtifactMeta = {
      id,
      title,
      createdAt: nowMs,
      heightPx,
      widthPx: null,
      sizeBytes: buf.length,
      imageAvailable: false,
      threadId,
    };
    await this.writeMeta(meta);

    if (input.emitEvent !== false && threadId && this.repos.threads.get(threadId)) {
      const event = {
        type: "html_artifact" as const,
        artifactId: id,
        title,
        previewUrl: `/api/artifacts/${id}`,
        ...(heightPx !== null ? { heightPx } : {}),
      };
      try {
        const rec = this.repos.threadEvents.append(threadId, "system", event);
        this.onThreadEvent?.(rec);
      } catch {
        /* thread event is best-effort; artifact remains readable */
      }
    }
    return meta;
  }

  async render(input: RenderArtifactInput): Promise<HtmlRenderSummary> {
    let meta: ArtifactMeta | null = null;
    let html: string;
    if (typeof input.artifactId === "string" && input.artifactId.length > 0) {
      const found = await this.readHtml(input.artifactId);
      if (!found) throw new ArtifactError("not_found", 404, "artifact not found");
      meta = found.meta;
      html = found.html;
    } else if (typeof input.html === "string") {
      html = this.validateHtml(input.html);
      meta = await this.createFromHtml({
        html,
        title: "Rendered HTML",
        ...(input.height !== undefined ? { heightPx: input.height } : {}),
        emitEvent: false,
      });
    } else {
      throw new ArtifactError("invalid_input", 400, "artifactId or html is required");
    }

    const width = Math.min(2560, Math.max(320, Math.floor(input.width ?? 1024)));
    const height = Math.min(4096, Math.max(240, Math.floor(input.height ?? 768)));
    const fullPage = input.fullPage !== false;
    const allowExternal = input.allowExternal === true;
    let result: ArtifactRenderResult;
    try {
      result = await this.renderer({ html, width, height, fullPage, allowExternal });
    } catch (e) {
      throw new ArtifactError(
        "render_failed",
        502,
        `HTML render failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!result.ok || typeof result.pngBase64 !== "string" || result.pngBase64.length === 0) {
      const code: ArtifactErrorCode = result.available === false ? "render_unavailable" : "render_failed";
      throw new ArtifactError(code, 503, result.error ?? "HTML render unavailable");
    }
    const png = Buffer.from(result.pngBase64, "base64");
    await this.ensureDir();
    await writeFile(this.pngPath(meta.id), png, { mode: 0o600 });
    const updatedMeta: ArtifactMeta = {
      ...meta,
      widthPx: result.width ?? width,
      heightPx: result.height ?? meta.heightPx ?? height,
      imageAvailable: true,
    };
    await this.writeMeta(updatedMeta);
    return {
      artifactId: meta.id,
      title: meta.title,
      url: `/api/artifacts/${meta.id}/image`,
      width: updatedMeta.widthPx ?? width,
      height: updatedMeta.heightPx ?? height,
      mimeType: "image/png",
      bytes: png.length,
      fullPage,
    };
  }
}
