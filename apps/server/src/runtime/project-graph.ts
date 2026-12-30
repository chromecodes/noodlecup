/**
 * Project file-graph builder (Graph RAG phase 1 — blueprint §4): strict
 * root-containment walk, deterministic link extraction (imports, markdown
 * links, wikilinks), weighted label-propagation communities, 60s TTL cache,
 * and the N-hop ego-graph context (local-search seam).
 *
 * Pure filesystem + in-memory: zero SQL, zero LLM, zero fabricated edges —
 * every node is a real file under the project root and every edge traces to a
 * real reference inside a real scanned file. Research:
 * docs/graph-rag-and-vault-graph-research.md.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  ProjectGraphSchema,
  type ProjectGraph,
  type ProjectGraphCluster,
  type ProjectGraphContext,
  type ProjectGraphEdge,
  type ProjectGraphEdgeKind,
  type ProjectGraphNode,
  type ProjectGraphNodeKind,
} from "@noodlecup/domain";

// ---------------------------------------------------------------------------
// Tunables (blueprint §4.1)
// ---------------------------------------------------------------------------

export const PROJECT_GRAPH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "release",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".parcel-cache",
  ".vite",
  "coverage",
  "target",
  "vendor",
  // Python virtualenvs & caches
  ".venv",
  "venv",
  "env",
  "virtualenv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".eggs",
  "site-packages",
  ".cache",
]);

/** Package manifests, lockfiles, and Python virtualenv metadata excluded from the graph. */
export const PROJECT_GRAPH_SKIP_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "composer.json",
  "composer.lock",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "pyvenv.cfg",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".gitignore",
  ".dockerignore",
]);

export function isSkippedDirName(name: string): boolean {
  if (PROJECT_GRAPH_SKIP_DIRS.has(name)) return true;
  if (name.endsWith(".egg-info") || name.endsWith(".dist-info")) return true;
  return false;
}

/** True when a project-relative file path belongs to a skipped dir, package manifest/lockfile, or venv artifact. */
export function isIgnoredGraphPath(relPath: string): boolean {
  const parts = relPath.split("/");
  const base = (parts[parts.length - 1] ?? "").toLowerCase();
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (isSkippedDirName(parts[i]!)) return true;
  }
  if (PROJECT_GRAPH_SKIP_BASENAMES.has(base)) return true;
  if (/^requirements(?:[._-].+)?\.txt$/i.test(base)) return true;
  if (base.endsWith(".pyc") || base.endsWith(".pyo") || base.endsWith(".pyd") || base.endsWith(".whl")) return true;
  if (base.endsWith(".lock") || base.endsWith(".min.js") || base.endsWith(".min.css")) return true;
  return false;
}

/**
 * When `rootPath` is a git working tree, ask git for all tracked and
 * non-gitignored untracked files (`-z` NUL-delimited, arg array only — zero
 * shell interpolation). Returns `null` when not a git repo or git fails so
 * the caller falls back to the directory walker.
 */
export function listGitRespectingFiles(rootPath: string): string[] | null {
  try {
    const res = spawnSync(
      "git",
      ["-C", rootPath, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: rootPath, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    if (res.status !== 0 || typeof res.stdout !== "string") return null;
    return res.stdout
      .split("\0")
      .map((entry) => entry.replace(/\\/g, "/"))
      .filter((entry) => entry.length > 0);
  } catch {
    return null;
  }
}

export const PROJECT_GRAPH_MAX_FILE_BYTES = 512 * 1024;
export const PROJECT_GRAPH_MAX_FILES_DEFAULT = 600;
export const PROJECT_GRAPH_MAX_FILES_MIN = 50;
export const PROJECT_GRAPH_MAX_FILES_MAX = 1500;
export const PROJECT_GRAPH_CACHE_TTL_MS = 60_000;
export const PROJECT_GRAPH_CACHE_MAX_ENTRIES = 8;
export const PROJECT_GRAPH_MAX_HOPS = 2;
const COMMUNITY_MAX_SWEEPS = 30;

/** Extensions whose first chunk is sniffed for binary content before parsing. */
const PARSEABLE_CODE_EXTS = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "md", "mdx", "markdown"]);
const CODE_EXTS = new Set([
  ...PARSEABLE_CODE_EXTS,
  "mts", "cts", "rs", "go", "java", "kt", "swift", "rb", "php", "c", "cpp", "h", "hpp", "cs", "sh", "bash", "lua",
]);
const MARKDOWN_EXTS = new Set(["md", "mdx", "markdown"]);
const CONFIG_EXTS = new Set([
  "json", "yaml", "yml", "toml", "ini", "env", "lock", "cfg", "conf", "xml", "graphql", "sql", "proto", "properties",
]);
const ASSET_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "bmp", "mp4", "webm", "mov", "mp3", "wav", "ogg",
  "woff", "woff2", "ttf", "otf", "eot", "pdf", "zip", "gz", "tar",
]);
const CONFIG_BASENAMES = new Set([
  "dockerfile", "makefile", "license", "license.md", "readme", ".gitignore", ".editorconfig", ".npmrc", ".nvmrc",
  ".dockerignore", ".eslintrc", ".prettierrc", ".babelrc",
]);
/** Markdown link targets extend to these when no extension is written. */
const MD_LINK_COMPLETIONS = [".md", ".mdx", ".markdown"];
const JS_RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css"];

export function clampMaxFiles(raw: number | undefined): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : PROJECT_GRAPH_MAX_FILES_DEFAULT;
  return Math.max(PROJECT_GRAPH_MAX_FILES_MIN, Math.min(PROJECT_GRAPH_MAX_FILES_MAX, n));
}

// ---------------------------------------------------------------------------
// Node classification
// ---------------------------------------------------------------------------

function extOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function classifyNode(path: string): ProjectGraphNodeKind {
  const ext = extOf(path);
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (CONFIG_BASENAMES.has(base)) return "config";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (CODE_EXTS.has(ext)) return "code";
  if (CONFIG_EXTS.has(ext)) return "config";
  if (ASSET_EXTS.has(ext)) return "asset";
  return "other";
}

function folderOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

export function looksBinary(buf: Buffer): boolean {
  const probe = buf.subarray(0, 8192);
  return probe.includes(0);
}

// ---------------------------------------------------------------------------
// Strict root-containment walker (blueprint §4.1)
// ---------------------------------------------------------------------------

export interface WalkResult {
  /** Real project files (project-relative, `/` separators), sorted by path. */
  files: string[];
  /** True when the maxFiles cap stopped the walk early. */
  truncated: boolean;
}

/**
 * Bounded, deterministic walk of `rootPath`. Skips PROJECT_GRAPH_SKIP_DIRS,
 * never follows symlinks (a symlink escaping the root is skipped entirely;
 * symlinks are never traversed even when they resolve inside the root), skips
 * oversize/binary files, and stops at `maxFiles` with `truncated: true`.
 */
export function walkProjectFiles(rootPath: string, maxFiles: number): WalkResult {
  const files: string[] = [];
  let truncated = false;
  let rootReal: string;
  try {
    rootReal = realpathSync(rootPath);
  } catch {
    return { files, truncated };
  }
  const resolvedRoot = resolve(rootPath);

  const acceptFile = (rel: string): boolean => {
    if (isIgnoredGraphPath(rel)) return false;
    const abs = join(resolvedRoot, rel);
    try {
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink() || !lst.isFile()) return false;
      const real = realpathSync(abs);
      if (real !== rootReal && !real.startsWith(`${rootReal}${sep}`)) return false;
      if (lst.size > PROJECT_GRAPH_MAX_FILE_BYTES) return false;
      if (looksBinary(readFileSync(abs) as Buffer)) return false;
    } catch {
      return false;
    }
    return true;
  };

  // Prefer git's own `.gitignore` resolution when inside a git repo.
  const gitFiles = listGitRespectingFiles(resolvedRoot);
  if (gitFiles !== null) {
    const sorted = [...new Set(gitFiles)].sort((a, b) => a.localeCompare(b));
    for (const rel of sorted) {
      if (rel.includes("..") && rel.split("/").includes("..")) continue;
      if (!acceptFile(rel)) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      files.push(rel);
    }
    return { files, truncated };
  }

  const visit = (absDir: string, relPrefix: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (isSkippedDirName(entry.name)) continue;
        visit(join(absDir, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!acceptFile(rel)) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      files.push(rel);
    }
  };
  visit(resolvedRoot, "");
  files.sort((a, b) => a.localeCompare(b));
  return { files, truncated };
}

// ---------------------------------------------------------------------------
// Reference extraction (blueprint §4.2) — candidates only; resolution against
// the real scanned file set decides what becomes an edge.
// ---------------------------------------------------------------------------

export interface RawRef {
  /** Import specifier / link target exactly as written. */
  raw: string;
  kind: ProjectGraphEdgeKind;
}

function stripJsLineComment(line: string): string {
  // Light-touch: imports/exports/require are matched on statement starts, so
  // only trailing `//` comments outside quotes matter in practice. A `//`
  // inside a specifier cannot precede a match that still resolves.
  const idx = line.indexOf("//");
  if (idx < 0) return line;
  const before = line.slice(0, idx);
  const quotes = (before.match(/["']/g) ?? []).length;
  return quotes % 2 === 0 ? before : line;
}

function stripBlockComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, " ");
}

const JS_STATIC_IMPORT_RE = /^\s*import\s+(?:[\w*{}\s,$]+\s+from\s+)?["']([^"']+)["']/;
const JS_EXPORT_FROM_RE = /^\s*export\s+(?:type\s+)?[\w*{}\s,$]+\s*from\s*["']([^"']+)["']/;
const JS_DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
const JS_REQUIRE_RE = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Extract import/export/require candidates from one JS/TS-family file. */
export function extractJsRefs(content: string): RawRef[] {
  const refs: RawRef[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    if (seen.has(raw)) return;
    seen.add(raw);
    refs.push({ raw, kind: "import" });
  };
  for (const lineRaw of stripBlockComments(content).split("\n")) {
    const line = stripJsLineComment(lineRaw);
    const staticMatch = line.match(JS_STATIC_IMPORT_RE);
    if (staticMatch?.[1]) push(staticMatch[1]);
    const exportMatch = line.match(JS_EXPORT_FROM_RE);
    if (exportMatch?.[1]) push(exportMatch[1]);
    for (const dyn of line.matchAll(JS_DYNAMIC_IMPORT_RE)) push(dyn[1]!);
    for (const req of line.matchAll(JS_REQUIRE_RE)) push(req[1]!);
  }
  return refs;
}

const PY_FROM_RE = /^\s*from\s+(\.+[\w.]*|[\w.]+)\s+import\s+\(?([\w\s,.*]+?)\)?\s*$/;

/**
 * Extract python import candidates. Emits the module itself plus each
 * imported name as `module.name` — only candidates that resolve to real
 * scanned files become edges, so emitting both is safe (never fabricated).
 * Relative imports keep their leading dots (`.x` = sibling of the source).
 */
export function extractPythonRefs(content: string): RawRef[] {
  const refs: RawRef[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    if (seen.has(raw)) return;
    seen.add(raw);
    refs.push({ raw, kind: "import" });
  };
  for (const line of content.split("\n")) {
    const from = line.match(PY_FROM_RE);
    if (from?.[1]) {
      const module = from[1]!;
      push(module);
      for (const part of from[2]!.split(",")) {
        const name = part.trim().replace(/\s+as\s+[\w.]+$/, "");
        if (name === "*" || !/^[\w.]+$/.test(name)) continue;
        push(`${module}.${name}`);
      }
      continue;
    }
    const plain = line.match(/^\s*import\s+(.+)$/);
    if (plain?.[1]) {
      for (const part of plain[1].split(",")) {
        const name = part.trim().replace(/\s+as\s+[\w.]+$/, "");
        if (/^[\w.]+$/.test(name)) push(name);
      }
    }
  }
  return refs;
}

const MD_LINK_RE = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const WIKI_LINK_RE = /\[\[([^\]\n]+)\]\]/g;

function isExternalHref(href: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(href);
}

/** Extract markdown links + Obsidian wikilinks (fence-aware) as candidates. */
export function extractMarkdownRefs(content: string): RawRef[] {
  const refs: RawRef[] = [];
  const seen = new Set<string>();
  const push = (raw: string, kind: ProjectGraphEdgeKind) => {
    const key = `${kind}:${raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ raw, kind });
  };
  let inFence = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const m of line.matchAll(MD_LINK_RE)) {
      const href = m[3]!;
      if (isExternalHref(href)) continue;
      const path = href.split("#")[0] ?? "";
      if (!path) continue;
      push(path, "markdown_link");
    }
    for (const m of line.matchAll(WIKI_LINK_RE)) {
      const inner = m[1]!.trim();
      if (!inner) continue;
      const pipe = inner.indexOf("|");
      const targetPart = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
      const target = (targetPart.split("#")[0] ?? "").trim();
      if (!target) continue;
      push(target, "wikilink");
    }
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Resolution against the real scanned file set (blueprint §4.2)
// ---------------------------------------------------------------------------

function normalizeRel(fromDir: string, specifier: string): string | null {
  const joined = resolve("/", fromDir, specifier).replace(/^\//, "");
  const segments: string[] = [];
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (segments.length === 0) return null; // escapes the project root
      segments.pop();
      continue;
    }
    segments.push(seg);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

/** Try every accepted resolution shape for a no-extension candidate. */
function resolveCandidate(
  candidate: string,
  fileSet: Set<string>,
): string | null {
  if (fileSet.has(candidate)) return candidate;
  for (const ext of JS_RESOLVE_EXTS) {
    if (fileSet.has(candidate + ext)) return candidate + ext;
  }
  for (const ext of JS_RESOLVE_EXTS) {
    if (fileSet.has(`${candidate}/index${ext}`)) return `${candidate}/index${ext}`;
  }
  return null;
}

/**
 * Resolve one JS/TS import specifier to a real scanned file, or null.
 * Handles relative paths, the `@/` → `src/` alias (only when the target
 * exists), ESM `.js` → `.ts`/`.tsx` mapping, extension completion, and
 * `index.*` files. Bare package specifiers never resolve (never fabricated).
 */
export function resolveJsSpecifier(
  specifier: string,
  sourcePath: string,
  fileSet: Set<string>,
): string | null {
  if (!specifier || specifier.startsWith("#")) return null;
  const fromDir = folderOf(sourcePath);
  const candidates: string[] = [];
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const rel = normalizeRel(fromDir, specifier);
    if (!rel) return null;
    candidates.push(rel);
  } else if (specifier.startsWith("@/")) {
    candidates.push(`src/${specifier.slice(2)}`, specifier.slice(2));
  } else if (specifier.startsWith("/")) {
    return null; // absolute host paths are not project edges
  } else {
    return null; // bare package specifier
  }
  for (const candidate of candidates) {
    const direct = resolveCandidate(candidate, fileSet);
    if (direct) return direct;
    const dot = candidate.lastIndexOf(".");
    const stem = dot > candidate.lastIndexOf("/") ? candidate.slice(0, dot) : null;
    if (stem) {
      const mapped = resolveCandidate(stem, fileSet);
      if (mapped) return mapped;
    }
  }
  return null;
}

/**
 * Resolve one python module candidate (dots → path) to a scanned file, or
 * null. Relative candidates (`.`-prefixed) resolve against the source file's
 * directory chain; absolute candidates against the project root. Package
 * candidates accept `__init__.py`.
 */
export function resolvePythonModule(
  module: string,
  sourcePath: string,
  fileSet: Set<string>,
): string | null {
  const relMatch = module.match(/^(\.+)([\w.]*)$/);
  let baseDir: string;
  let modPath: string;
  if (relMatch) {
    const dots = relMatch[1]!.length;
    let dir = folderOf(sourcePath);
    for (let i = 1; i < dots; i += 1) {
      const parent = folderOf(dir);
      if (parent === dir) return null; // too many dots — would escape the root
      dir = parent;
    }
    baseDir = dir;
    modPath = relMatch[2] ?? "";
  } else {
    if (!/^[\w.]+$/.test(module)) return null;
    baseDir = "";
    modPath = module;
  }
  const parts = modPath ? modPath.split(".") : [];
  if (parts.length === 0) return null;
  const base = [baseDir, ...parts].filter(Boolean).join("/");
  for (const candidate of [`${base}.py`, `${base}/__init__.py`]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** Basename with the markdown extension stripped (mirrors vaultLinks.ts). */
function wikiBaseName(path: string): string {
  const segments = path.replace(/\\/g, "/").split("/").filter((s) => s.length > 0);
  const last = segments[segments.length - 1] ?? path;
  return last.replace(/\.(md|markdown)$/i, "");
}

/** Resolve a wikilink target: exact extensionless path first, then basename. */
export function resolveWikiTarget(target: string, paths: readonly string[]): string | null {
  const wantedPath = target.replace(/\\/g, "/").replace(/\.(md|markdown)$/i, "");
  const wantedBase = wikiBaseName(target);
  for (const p of paths) {
    if (p.replace(/\\/g, "/").replace(/\.(md|markdown)$/i, "") === wantedPath) return p;
  }
  for (const p of paths) {
    if (wikiBaseName(p) === wantedBase) return p;
  }
  return null;
}

/**
 * Resolve one markdown link href (relative to its source file, like standard
 * markdown) to a scanned file. Extensionless targets complete with the
 * markdown extensions. Absolute/escaping targets resolve to null.
 */
export function resolveMarkdownHref(href: string, sourcePath: string, fileSet: Set<string>): string | null {
  const decoded = decodeHref(href.split("#")[0] ?? "").replace(/\\/g, "/");
  if (!decoded || decoded.startsWith("/")) return null;
  const rel = normalizeRel(folderOf(sourcePath), decoded);
  if (!rel) return null;
  if (fileSet.has(rel)) return rel;
  const dot = rel.lastIndexOf(".");
  const hasExt = dot > rel.lastIndexOf("/") && dot > 0;
  if (!hasExt) {
    for (const completion of MD_LINK_COMPLETIONS) {
      if (fileSet.has(rel + completion)) return rel + completion;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Community detection — deterministic weighted label propagation (§4.3)
// ---------------------------------------------------------------------------

/**
 * Weighted label propagation with deterministic tie-breaking: nodes are swept
 * in sorted order; each adopts the max-weight neighbor community (ties →
 * smallest label). Returns a community id per node for communities with ≥ 2
 * members; isolated/singleton nodes are absent (unclustered).
 */
export function detectCommunities(
  paths: readonly string[],
  adjacency: ReadonlyMap<string, Array<{ to: string; weight: number }>>,
): Map<string, string> {
  const order = [...paths].sort((a, b) => a.localeCompare(b));
  const labels = new Map<string, string>();
  for (const p of order) labels.set(p, p);
  for (let sweep = 0; sweep < COMMUNITY_MAX_SWEEPS; sweep += 1) {
    let changed = false;
    for (const p of order) {
      const neighbors = adjacency.get(p) ?? [];
      if (neighbors.length === 0) continue;
      const tally = new Map<string, number>();
      for (const { to, weight } of neighbors) {
        const label = labels.get(to);
        if (label === undefined) continue;
        tally.set(label, (tally.get(label) ?? 0) + weight);
      }
      let bestLabel: string | null = null;
      let bestWeight = 0;
      for (const [label, weight] of [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (weight > bestWeight) {
          bestWeight = weight;
          bestLabel = label;
        }
      }
      const current = labels.get(p)!;
      if (bestLabel !== null && bestLabel !== current) {
        labels.set(p, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // Groups with >= 2 members become communities; singletons drop out.
  const groups = new Map<string, string[]>();
  for (const p of order) {
    const label = labels.get(p)!;
    const members = groups.get(label);
    if (members) members.push(p);
    else groups.set(label, [p]);
  }
  const result = new Map<string, string>();
  const kept = [...groups.entries()].filter(([, members]) => members.length >= 2);
  kept.sort((a, b) => {
    const size = b[1].length - a[1].length;
    if (size !== 0) return size;
    return a[1][0]!.localeCompare(b[1][0]!);
  });
  kept.forEach(([, members], index) => {
    const id = `c${index}`;
    for (const p of members) result.set(p, id);
  });
  return result;
}

/** Deepest common ancestor folder of the given folder paths ("" = root). */
function commonAncestor(folders: readonly string[]): string {
  if (folders.length === 0) return "";
  let prefix = folders[0]!.split("/");
  for (const f of folders.slice(1)) {
    const segs = f.split("/");
    let i = 0;
    while (i < prefix.length && i < segs.length && prefix[i] === segs[i]) i += 1;
    prefix = prefix.slice(0, i);
    if (prefix.length === 0) return "";
  }
  return prefix.join("/");
}

function buildCluster(
  id: string,
  members: readonly string[],
  nodesById: ReadonlyMap<string, ProjectGraphNode>,
): ProjectGraphCluster {
  // Root-level members count as their first-level folder for labeling.
  const labelFolders = members.map((p) => {
    const node = nodesById.get(p)!;
    return node.folder === "" ? (p.split("/")[0] ?? "") : node.folder;
  });
  const dominant = commonAncestor(labelFolders);
  let hub = members[0]!;
  let hubDegree = -1;
  for (const p of members) {
    const degree = nodesById.get(p)!.degree;
    if (degree > hubDegree || (degree === hubDegree && p.localeCompare(hub) < 0)) {
      hub = p;
      hubDegree = degree;
    }
  }
  const hubNode = nodesById.get(hub)!;
  const label = dominant || hubNode.name;
  return { id, label, nodeCount: members.length, dominantFolder: dominant, hubNodeId: hub };
}

// ---------------------------------------------------------------------------
// Graph assembly
// ---------------------------------------------------------------------------

export interface BuildProjectGraphOptions {
  projectId: string;
  rootPath: string;
  maxFiles?: number;
}

/**
 * Build the full `ProjectGraph` for a project root: walk → extract → resolve
 * → cluster → stats. Deterministic: identical inputs produce identical graphs.
 */
export function buildProjectGraph(opts: BuildProjectGraphOptions): ProjectGraph {
  const maxFiles = clampMaxFiles(opts.maxFiles);
  const walk = walkProjectFiles(opts.rootPath, maxFiles);
  const fileSet = new Set(walk.files);

  const nodes: ProjectGraphNode[] = walk.files.map((path) => {
    const base = path.slice(path.lastIndexOf("/") + 1);
    return {
      id: path,
      path,
      name: base,
      folder: folderOf(path),
      ext: extOf(path) ? `.${extOf(path)}` : "",
      kind: classifyNode(path),
      sizeBytes: 0,
      clusterId: "",
      clusterLabel: "",
      degree: 0,
      inDegree: 0,
      outDegree: 0,
    };
  });
  const nodesById = new Map(nodes.map((n) => [n.id, n]));

  // Edge accumulation: (source, target, kind) → weight.
  const edgeWeights = new Map<string, number>();
  const addEdge = (source: string, target: string, kind: ProjectGraphEdgeKind) => {
    if (source === target) return;
    if (!nodesById.has(source) || !nodesById.has(target)) return;
    const key = `${source}\u0000${target}\u0000${kind}`;
    edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1);
  };

  for (const path of walk.files) {
    const ext = extOf(path);
    const abs = join(opts.rootPath, path);
    let content: string;
    try {
      content = readFileSync(abs, "utf8");
    } catch {
      continue; // unreadable files keep their node, contribute no edges
    }
    if (CODE_EXTS.has(ext) && !MARKDOWN_EXTS.has(ext)) {
      const isPy = ext === "py";
      for (const ref of isPy ? extractPythonRefs(content) : extractJsRefs(content)) {
        const target = isPy
          ? resolvePythonModule(ref.raw, path, fileSet)
          : resolveJsSpecifier(ref.raw, path, fileSet);
        if (target) addEdge(path, target, "import");
      }
    } else if (MARKDOWN_EXTS.has(ext)) {
      for (const ref of extractMarkdownRefs(content)) {
        if (ref.kind === "wikilink") {
          const target = resolveWikiTarget(ref.raw, walk.files);
          if (target) addEdge(path, target, "wikilink");
        } else {
          const target = resolveMarkdownHref(ref.raw, path, fileSet);
          if (target) addEdge(path, target, "markdown_link");
        }
      }
    }
  }

  const edges: ProjectGraphEdge[] = [...edgeWeights.entries()]
    .map(([key, weight]) => {
      const [source, target, kind] = key.split("\u0000");
      return { source: source!, target: target!, kind: kind as ProjectGraphEdgeKind, weight };
    })
    .sort(
      (a, b) =>
        a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || a.kind.localeCompare(b.kind),
    );

  // Degrees + adjacency (undirected view for community detection).
  const adjacency = new Map<string, Array<{ to: string; weight: number }>>();
  for (const node of nodes) {
    node.outDegree = 0;
    node.inDegree = 0;
    adjacency.set(node.id, []);
  }
  for (const edge of edges) {
    const source = nodesById.get(edge.source)!;
    const target = nodesById.get(edge.target)!;
    source.outDegree += 1;
    target.inDegree += 1;
    adjacency.get(edge.source)!.push({ to: edge.target, weight: edge.weight });
    adjacency.get(edge.target)!.push({ to: edge.source, weight: edge.weight });
  }
  for (const node of nodes) {
    node.degree = node.inDegree + node.outDegree;
    node.sizeBytes = 0;
    try {
      node.sizeBytes = statSync(join(opts.rootPath, node.path)).size;
    } catch {
      /* size is best-effort */
    }
  }

  // Communities over connected nodes only; isolated files stay unclustered.
  const connected = nodes.filter((n) => n.degree > 0).map((n) => n.id);
  const membership = detectCommunities(connected, adjacency);
  const clusters: ProjectGraphCluster[] = [];
  const byCluster = new Map<string, string[]>();
  for (const [path, clusterId] of membership) {
    const members = byCluster.get(clusterId);
    if (members) members.push(path);
    else byCluster.set(clusterId, [path]);
  }
  const sortedClusters = [...byCluster.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [clusterId, members] of sortedClusters) {
    const cluster = buildCluster(clusterId, members, nodesById);
    clusters.push(cluster);
    for (const p of members) {
      const node = nodesById.get(p)!;
      node.clusterId = cluster.id;
      node.clusterLabel = cluster.label;
    }
  }

  const isolatedFiles = nodes.filter((n) => n.degree === 0).length;
  return ProjectGraphSchema.parse({
    projectId: opts.projectId,
    rootPath: opts.rootPath,
    nodes,
    edges,
    clusters,
    stats: {
      totalFiles: nodes.length,
      totalEdges: edges.length,
      isolatedFiles,
      truncated: walk.truncated,
      scannedAt: Date.now(),
    },
    truncated: walk.truncated,
  });
}

// ---------------------------------------------------------------------------
// TTL cache (blueprint §4.4)
// ---------------------------------------------------------------------------

interface CacheEntry {
  graph: ProjectGraph;
  expiresAt: number;
}

const graphCache = new Map<string, CacheEntry>();

function cacheKey(projectId: string, maxFiles: number): string {
  return `${projectId}:${maxFiles}`;
}

/** Read a live cache entry, or undefined. Expired entries are dropped. */
export function readCachedGraph(projectId: string, maxFiles: number): ProjectGraph | undefined {
  const key = cacheKey(projectId, maxFiles);
  const entry = graphCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    graphCache.delete(key);
    return undefined;
  }
  return entry.graph;
}

/** Store a graph (bypassed by refresh=1), evicting the oldest entry if full. */
export function storeGraph(graph: ProjectGraph, maxFiles: number): void {
  while (graphCache.size >= PROJECT_GRAPH_CACHE_MAX_ENTRIES) {
    const oldest = [...graphCache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
    if (!oldest) break;
    graphCache.delete(oldest[0]);
  }
  graphCache.set(cacheKey(graph.projectId, maxFiles), { graph, expiresAt: Date.now() + PROJECT_GRAPH_CACHE_TTL_MS });
}

/** Drop cached graphs (all, or one project's) — used by tests and refresh. */
export function invalidateGraphCache(projectId?: string): void {
  if (!projectId) {
    graphCache.clear();
    return;
  }
  for (const key of [...graphCache.keys()]) {
    if (key.startsWith(`${projectId}:`)) graphCache.delete(key);
  }
}

// ---------------------------------------------------------------------------
// N-hop ego-graph context (local-search seam, blueprint §4.5)
// ---------------------------------------------------------------------------

/**
 * Build the N-hop neighborhood of one file from a (cached) graph. Returns
 * null when the path is not a node of this graph. Deterministic; hops is
 * clamped to [1, PROJECT_GRAPH_MAX_HOPS].
 */
export function buildProjectGraphContext(
  graph: ProjectGraph,
  path: string,
  hops: number,
): ProjectGraphContext | null {
  const center = graph.nodes.find((n) => n.id === path);
  if (!center) return null;
  const clampedHops = Math.max(1, Math.min(PROJECT_GRAPH_MAX_HOPS, Math.floor(hops) || 1));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const adjacent = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adjacent.has(edge.source)) adjacent.set(edge.source, new Set());
    if (!adjacent.has(edge.target)) adjacent.set(edge.target, new Set());
    adjacent.get(edge.source)!.add(edge.target);
    adjacent.get(edge.target)!.add(edge.source);
  }
  const visited = new Set<string>([center.id]);
  let frontier = new Set<string>([center.id]);
  for (let hop = 0; hop < clampedHops; hop += 1) {
    const next = new Set<string>();
    for (const id of frontier) {
      for (const to of adjacent.get(id) ?? []) {
        if (!visited.has(to)) {
          visited.add(to);
          next.add(to);
        }
      }
    }
    frontier = next;
  }
  const neighborIds = [...visited].filter((id) => id !== center.id).sort((a, b) => a.localeCompare(b));
  const include = new Set([center.id, ...neighborIds]);
  const neighbors = neighborIds.map((id) => byId.get(id)!).filter(Boolean);
  const edges = graph.edges.filter((e) => include.has(e.source) && include.has(e.target));
  const clusterPeers =
    center.clusterId === ""
      ? []
      : graph.nodes
          .filter((n) => n.clusterId === center.clusterId && !include.has(n.id))
          .sort((a, b) => a.path.localeCompare(b.path));
  const context: ProjectGraphContext = {
    center: center.id,
    hops: clampedHops,
    neighbors,
    edges,
    clusterPeers,
  };
  return context;
}
