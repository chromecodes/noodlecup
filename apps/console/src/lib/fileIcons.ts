/**
 * Pure extension → icon-kind classifier for T3-style monochrome file icons.
 * React-free so both file links and the File Manager tree share one mapping.
 */

export type FileIconKind =
  | "markdown"
  | "code"
  | "config"
  | "data"
  | "style"
  | "shell"
  | "image"
  | "text"
  | "file";

const EXT_KIND: Record<string, FileIconKind> = {
  // Markdown / docs
  md: "markdown",
  mdx: "markdown",
  rst: "markdown",
  adoc: "markdown",
  // Code
  ts: "code",
  tsx: "code",
  mts: "code",
  cts: "code",
  js: "code",
  jsx: "code",
  mjs: "code",
  cjs: "code",
  py: "code",
  pyi: "code",
  rs: "code",
  go: "code",
  java: "code",
  kt: "code",
  swift: "code",
  c: "code",
  cc: "code",
  cpp: "code",
  h: "code",
  hpp: "code",
  cs: "code",
  rb: "code",
  php: "code",
  lua: "code",
  zig: "code",
  sql: "code",
  html: "code",
  htm: "code",
  vue: "code",
  svelte: "code",
  // Config
  json: "config",
  jsonc: "config",
  yaml: "config",
  yml: "config",
  toml: "config",
  ini: "config",
  cfg: "config",
  conf: "config",
  xml: "config",
  lock: "config",
  // Data / tabular
  csv: "data",
  tsv: "data",
  parquet: "data",
  jsonl: "data",
  ndjson: "data",
  // Styles
  css: "style",
  scss: "style",
  sass: "style",
  less: "style",
  // Shell / scripts
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "shell",
  bat: "shell",
  // Images / graphics
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  ico: "image",
  bmp: "image",
  avif: "image",
  // Plain text / logs
  txt: "text",
  log: "text",
  diff: "text",
  patch: "text",
};

/**
 * Additional real file extensions without a dedicated icon bucket yet.
 * Deliberately excludes units/durations/version tags (`s`, `sec`, `ms`,
 * `min`, `hr`, `h`, `d`, `k`, `m`, `b`, `kb`, `mb`, `gb`, `tb`, `px`, `rem`,
 * `em`, `x`, `z`, `rc`, `alpha`, `beta`, `dev`, `next`, `pre`).
 */
const EXTRA_KNOWN_FILE_EXTENSIONS: readonly string[] = [
  "env",
  "map",
  "prisma",
  "graphql",
  "gql",
  "proto",
  "tf",
  "hcl",
  "tfvars",
  "gradle",
  "cmake",
  "plist",
  "pdf",
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "wasm",
  "sqlite",
  "sqlite3",
  "db",
  "astro",
  "mp4",
  "mp3",
  "wav",
  "webm",
  "ogg",
  "mov",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "dts",
  "lockb",
  "editorconfig",
  "gitignore",
  "npmrc",
  "nvmrc",
  "prettierrc",
  "eslintrc",
  "babelrc",
  "dockerfile",
  "makefile",
  "service",
  "desktop",
  "spec",
  "snap",
  "cjs",
  "r",
  "scala",
  "ex",
  "exs",
  "erl",
  "clj",
  "cljs",
  "hs",
  "ml",
  "mli",
  "nix",
  "vim",
  "tex",
  "bib",
  "org",
  "ipynb",
  "sol",
  "glsl",
  "wgsl",
];

/**
 * Single source of truth for real file extensions shared by icon mapping and
 * prose autolinking (prevents `12.5s`, `0.8ms`, `v2.1.0-rc1`, `3.5B` false hits).
 */
export const KNOWN_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...Object.keys(EXT_KIND),
  ...EXTRA_KNOWN_FILE_EXTENSIONS,
]);

/** Classify a file path or filename into a semantic icon kind. */
export function classifyFileIcon(filePath: string): FileIconKind {
  const base = (filePath.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!base) return "file";
  if (base === "dockerfile" || base === "makefile") return "shell";
  if (base.endsWith(".env") || base.startsWith(".env.")) return "config";
  if (base.startsWith(".") && !base.slice(1).includes(".")) return "config";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "file";
  const ext = base.slice(dot + 1);
  return EXT_KIND[ext] ?? "file";
}
