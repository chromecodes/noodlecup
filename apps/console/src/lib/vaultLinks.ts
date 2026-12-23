/**
 * Pure Obsidian-style helpers for the Vault module: `[[wiki-link]]`
 * extraction/resolution, heading outline (reusing `headingSections.ts`),
 * text stats, and backlink discovery. Zero React/DOM/API.
 */
import { splitMarkdownByHeadings, stripInlineMarkdown } from "../components/markdown/headingSections.js";

export interface WikiLink {
  /** Link target as written (without alias/heading, trimmed). */
  target: string;
  /** Optional display alias after `|`. */
  alias?: string;
  /** Optional heading fragment after `#`. */
  heading?: string;
  /** Full raw match, e.g. `[[other-note#Section|label]]`. */
  raw: string;
}

const WIKI_LINK_RE = /\[\[([^\]\n]+)\]\]/g;

/** Extract `[[wiki-links]]` outside fenced code blocks, in document order. */
export function extractWikiLinks(content: string): WikiLink[] {
  const links: WikiLink[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of line.matchAll(WIKI_LINK_RE)) {
      const raw = match[0];
      const inner = match[1]!.trim();
      if (inner.length === 0) continue;
      const pipe = inner.indexOf("|");
      const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() || undefined : undefined;
      const targetPart = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
      const hash = targetPart.indexOf("#");
      const heading = hash >= 0 ? targetPart.slice(hash + 1).trim() || undefined : undefined;
      const target = (hash >= 0 ? targetPart.slice(0, hash) : targetPart).trim();
      if (target.length === 0 && !heading) continue;
      links.push({ target, ...(alias ? { alias } : {}), ...(heading ? { heading } : {}), raw });
    }
  }
  return links;
}

/** Basename of a vault path/target with the markdown extension stripped. */
export function wikiTargetBaseName(pathOrTarget: string): string {
  const normalized = pathOrTarget.replace(/\\/g, "/");
  const segments = normalized.split("/").filter((s) => s.length > 0);
  const last = segments[segments.length - 1] ?? normalized;
  return last.replace(/\.(md|markdown)$/i, "");
}

/**
 * Resolve a wiki-link target against known vault file paths: exact
 * extensionless path match first, then basename match. Returns the
 * matching path or null.
 */
export function resolveWikiLinkTarget(target: string, filePaths: readonly string[]): string | null {
  const wantedPath = target.replace(/\\/g, "/").replace(/\.(md|markdown)$/i, "");
  const wantedBase = wikiTargetBaseName(target);
  for (const p of filePaths) {
    if (p.replace(/\\/g, "/").replace(/\.(md|markdown)$/i, "") === wantedPath) return p;
  }
  for (const p of filePaths) {
    if (wikiTargetBaseName(p) === wantedBase) return p;
  }
  return null;
}

export interface VaultOutlineEntry {
  level: number;
  title: string;
}

/**
 * Heading outline for the File Inspector: H1s scanned directly, H2/H3 via
 * the shared `splitMarkdownByHeadings` helper (fence-aware).
 */
export function getHeadingOutline(content: string): VaultOutlineEntry[] {
  const entries: VaultOutlineEntry[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (m) entries.push({ level: 1, title: stripInlineMarkdown(m[1]!) });
  }
  for (const section of splitMarkdownByHeadings(content)) {
    if (section.heading) {
      entries.push({ level: section.heading.level, title: section.heading.title });
    }
  }
  return entries;
}

export interface VaultTextStats {
  words: number;
  lines: number;
  bytes: number;
}

export function countTextStats(content: string): VaultTextStats {
  const trimmed = content.trim();
  return {
    words: trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length,
    lines: content.length === 0 ? 0 : content.split("\n").length,
    bytes: new TextEncoder().encode(content).length,
  };
}

export interface VaultFileContent {
  path: string;
  content: string;
}

/**
 * Files (other than the target itself) whose wiki-links resolve to
 * `targetPath` — the Vault File Inspector backlinks list.
 */
export function findBacklinks(
  files: readonly VaultFileContent[],
  targetPath: string,
): VaultFileContent[] {
  const paths = files.map((f) => f.path);
  return files.filter((file) => {
    if (file.path === targetPath) return false;
    return extractWikiLinks(file.content).some(
      (link) => link.target.length > 0 && resolveWikiLinkTarget(link.target, paths) === targetPath,
    );
  });
}

/** All outgoing wiki-links of a file resolved (when possible) to vault paths. */
export function outgoingLinks(
  content: string,
  filePaths: readonly string[],
): Array<WikiLink & { resolvedPath: string | null }> {
  return extractWikiLinks(content).map((link) => ({
    ...link,
    resolvedPath: link.target.length > 0 ? resolveWikiLinkTarget(link.target, filePaths) : null,
  }));
}
