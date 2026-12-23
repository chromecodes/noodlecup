import { lstat, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { VaultFile, VaultSource, VaultTreeNode } from "@noodlecup/domain";

export class VaultError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "VaultError";
  }
}

export interface VaultServiceOptions {
  /** Noodlecup home (`~/.noodlecup` by default); roots derive from it. */
  home?: string;
  vaultRoot?: string;
  scratchRoot?: string;
  archiveRoot?: string;
  /** Resolver for `project-docs` source; injected by routes from the project repo. */
  getProjectDocsRoot?: (projectId?: string) => string | null | Promise<string | null>;
}

const WRITABLE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

function countWords(content: string): number {
  const trimmed = content.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
}

function assertRelativePath(relPath: string): string {
  if (relPath.includes("\0")) throw new VaultError(400, "invalid path");
  if (isAbsolute(relPath)) throw new VaultError(403, "path traversal rejected");
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.some((s) => s === "..")) throw new VaultError(403, "path traversal rejected");
  return segments.join("/");
}

/**
 * Safe server-backed vault over allowlisted roots only:
 * `vault` (`<home>/vault`), `scratch` (`<home>/scratch`),
 * `archive` (`<home>/vault/.archive`), and optional `project-docs`
 * (a project's `docs/` folder). Every operation resolves the realpath of
 * the target (and each existing ancestor) and requires it to stay inside
 * the real root; symlinks escaping the root are rejected.
 */
export class VaultService {
  private readonly home: string;
  private readonly vaultRoot: string;
  private readonly scratchRoot: string;
  private readonly archiveRoot: string;
  private readonly getProjectDocsRoot?: VaultServiceOptions["getProjectDocsRoot"];

  constructor(opts: VaultServiceOptions = {}) {
    this.home = opts.home ?? join(homedir(), ".noodlecup");
    this.vaultRoot = opts.vaultRoot ?? join(this.home, "vault");
    this.scratchRoot = opts.scratchRoot ?? join(this.home, "scratch");
    this.archiveRoot = opts.archiveRoot ?? join(this.home, "vault", ".archive");
    this.getProjectDocsRoot = opts.getProjectDocsRoot;
  }

  /** Lexical root for a source (project-docs resolves via the injected repo lookup). */
  async rootFor(source: VaultSource, projectId?: string): Promise<string> {
    switch (source) {
      case "vault":
        return this.vaultRoot;
      case "scratch":
        return this.scratchRoot;
      case "archive":
        return this.archiveRoot;
      case "project-docs": {
        const root = this.getProjectDocsRoot ? await this.getProjectDocsRoot(projectId) : null;
        if (!root) throw new VaultError(404, "project docs not available");
        return root;
      }
    }
  }

  /**
   * Resolve `relPath` inside `root` safely. Lexical traversal is rejected
   * first; then every existing path component is lstat-checked (symlinks
   * rejected) and the realpath must stay inside the real root.
   * With `createParents`, missing ancestor directories are created inside
   * the root first (still symlink-checked).
   */
  private async resolveSafe(
    root: string,
    relPath: string,
    opts: { createParents?: boolean } = {},
  ): Promise<{ absPath: string; rel: string }> {
    const rel = assertRelativePath(relPath);
    await mkdir(root, { recursive: true });
    const realRoot = await realpath(root);
    const absPath = rel.length > 0 ? resolve(root, ...rel.split("/")) : resolve(root);
    if (absPath !== resolve(root) && !absPath.startsWith(resolve(root) + sep)) {
      throw new VaultError(403, "path traversal rejected");
    }
    if (opts.createParents && dirname(absPath) !== resolve(root)) {
      await mkdir(dirname(absPath), { recursive: true });
    }
    // Walk existing components: reject symlink escapes anywhere along the path.
    const segments = rel.length > 0 ? rel.split("/") : [];
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      let info;
      try {
        info = await lstat(current);
      } catch {
        break; // does not exist yet — remaining components cannot be symlinks
      }
      if (info.isSymbolicLink()) throw new VaultError(403, "symlink escapes vault root");
    }
    // Realpath prefix check for whatever exists (root always exists).
    try {
      const realTarget = await realpath(absPath);
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
        throw new VaultError(403, "path traversal rejected");
      }
    } catch (e) {
      if (e instanceof VaultError) throw e;
      // ENOENT on the final component is fine (create flows); parent was checked above.
      const parentReal = await realpath(dirname(absPath)).catch(() => null);
      if (parentReal && parentReal !== realRoot && !parentReal.startsWith(realRoot + sep)) {
        throw new VaultError(403, "path traversal rejected");
      }
    }
    return { absPath, rel };
  }

  private async assertFileWrite(rel: string): Promise<void> {
    const lower = rel.toLowerCase();
    const dot = lower.lastIndexOf(".");
    const ext = dot >= 0 ? lower.slice(dot) : "";
    if (!WRITABLE_EXTENSIONS.has(ext)) {
      throw new VaultError(400, "only .md, .markdown, and .txt files can be written to the vault");
    }
  }

  /** Nested tree for a source root, directories first, alphabetical within each level. */
  async getTree(source: VaultSource, opts: { projectId?: string; includeArchived?: boolean } = {}): Promise<VaultTreeNode> {
    const root = await this.rootFor(source, opts.projectId);
    await mkdir(root, { recursive: true });
    const realRoot = await realpath(root);
    const walk = async (absDir: string, relDir: string): Promise<VaultTreeNode[]> => {
      let entries;
      try {
        entries = await readdir(absDir, { withFileTypes: true });
      } catch {
        return [];
      }
      const nodes: VaultTreeNode[] = [];
      const sorted = [...entries].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      );
      for (const entry of sorted) {
        // Skip the archive dir inside the vault root unless explicitly included.
        if (source === "vault" && relDir === "" && entry.name === ".archive" && !opts.includeArchived) continue;
        if (entry.isSymbolicLink()) continue; // never follow symlinks into the tree
        const abs = join(absDir, entry.name);
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          nodes.push({
            name: entry.name,
            path: rel,
            type: "directory",
            children: await walk(abs, rel),
          });
        } else if (entry.isFile()) {
          const info = await stat(abs).catch(() => null);
          nodes.push({
            name: entry.name,
            path: rel,
            type: "file",
            sizeBytes: info?.size ?? null,
            modifiedAt: info?.mtimeMs ?? null,
          });
        }
      }
      // Directories first (stable alphabetical within each group).
      nodes.sort((a, b) => {
        if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
        return 0;
      });
      void realRoot;
      return nodes;
    };
    return {
      name: source,
      path: "",
      type: "directory",
      children: await walk(root, ""),
    };
  }

  async getFile(source: VaultSource, relPath: string, projectId?: string): Promise<VaultFile> {
    const root = await this.rootFor(source, projectId);
    const { absPath, rel } = await this.resolveSafe(root, relPath);
    let info;
    try {
      info = await stat(absPath);
    } catch {
      throw new VaultError(404, "file not found");
    }
    if (!info.isFile()) throw new VaultError(400, "not a file");
    const content = await readFile(absPath, "utf8");
    return {
      source,
      path: rel,
      content,
      sizeBytes: info.size,
      lines: content.length === 0 ? 0 : content.split("\n").length,
      words: countWords(content),
      modifiedAt: info.mtimeMs,
    };
  }

  async putFile(source: VaultSource, relPath: string, content: string, projectId?: string): Promise<VaultFile> {
    if (source === "archive") throw new VaultError(400, "cannot write directly into the archive");
    const root = await this.rootFor(source, projectId);
    const { absPath, rel } = await this.resolveSafe(root, relPath, { createParents: true });
    await this.assertFileWrite(rel);
    const existing = await lstat(absPath).catch(() => null);
    if (existing?.isSymbolicLink()) throw new VaultError(403, "symlink escapes vault root");
    if (existing && !existing.isFile()) throw new VaultError(400, "path is not a file");
    await writeFile(absPath, content, "utf8");
    return this.getFile(source, rel, projectId);
  }

  /**
   * Move a file into `<archive>/<original-source>/<relative-path>` so the
   * original location is preserved in the archived path itself. Project-docs
   * files require explicit `confirm`.
   */
  async archiveFile(
    source: VaultSource,
    relPath: string,
    opts: { projectId?: string; confirm?: boolean } = {},
  ): Promise<{ source: VaultSource; path: string; originalSource: VaultSource; originalPath: string }> {
    if (source === "archive") throw new VaultError(400, "file is already archived");
    if (source === "project-docs" && opts.confirm !== true) {
      throw new VaultError(400, "archiving a project docs file requires explicit confirmation");
    }
    const root = await this.rootFor(source, opts.projectId);
    const { absPath, rel } = await this.resolveSafe(root, relPath);
    const info = await stat(absPath).catch(() => null);
    if (!info?.isFile()) throw new VaultError(404, "file not found");
    const archivedRel = `${source}/${rel}`;
    const dest = await this.resolveSafe(this.archiveRoot, archivedRel, { createParents: true });
    await mkdir(dirname(dest.absPath), { recursive: true });
    const destExisting = await lstat(dest.absPath).catch(() => null);
    if (destExisting?.isSymbolicLink()) throw new VaultError(403, "symlink escapes vault root");
    await rename(absPath, dest.absPath);
    return { source: "archive", path: dest.rel, originalSource: source, originalPath: rel };
  }

  /**
   * Restore an archived file (`<original-source>/<relative-path>` inside the
   * archive root) back to its original folder. Project-docs restores require
   * explicit `confirm` and a resolvable project root.
   */
  async restoreFile(
    archivedPath: string,
    opts: { projectId?: string; confirm?: boolean } = {},
  ): Promise<{ source: VaultSource; path: string }> {
    const rel = assertRelativePath(archivedPath);
    const slash = rel.indexOf("/");
    const originalSource = (slash > 0 ? rel.slice(0, slash) : "") as VaultSource;
    const originalRel = slash > 0 ? rel.slice(slash + 1) : "";
    if (!["vault", "scratch", "project-docs"].includes(originalSource) || originalRel.length === 0) {
      throw new VaultError(400, "invalid archived path");
    }
    if (originalSource === "project-docs" && opts.confirm !== true) {
      throw new VaultError(400, "restoring a project docs file requires explicit confirmation");
    }
    const archived = await this.resolveSafe(this.archiveRoot, rel);
    const info = await stat(archived.absPath).catch(() => null);
    if (!info?.isFile()) throw new VaultError(404, "archived file not found");
    const root = await this.rootFor(originalSource, opts.projectId);
    const dest = await this.resolveSafe(root, originalRel, { createParents: true });
    await mkdir(dirname(dest.absPath), { recursive: true });
    const destExisting = await lstat(dest.absPath).catch(() => null);
    if (destExisting?.isSymbolicLink()) throw new VaultError(403, "symlink escapes vault root");
    await rename(archived.absPath, dest.absPath);
    return { source: originalSource, path: dest.rel };
  }

  /** Permanent delete of a single file inside an allowlisted root. Project-docs requires confirm. */
  async deleteFile(
    source: VaultSource,
    relPath: string,
    opts: { projectId?: string; confirm?: boolean } = {},
  ): Promise<void> {
    if (source === "project-docs" && opts.confirm !== true) {
      throw new VaultError(400, "deleting a project docs file requires explicit confirmation");
    }
    const root = await this.rootFor(source, opts.projectId);
    const { absPath } = await this.resolveSafe(root, relPath);
    const info = await lstat(absPath).catch(() => null);
    if (!info) throw new VaultError(404, "file not found");
    if (info.isSymbolicLink()) throw new VaultError(403, "symlink escapes vault root");
    if (!info.isFile()) throw new VaultError(400, "only files can be deleted");
    await unlink(absPath);
  }
}

export function createVaultService(opts: VaultServiceOptions = {}): VaultService {
  return new VaultService(opts);
}
