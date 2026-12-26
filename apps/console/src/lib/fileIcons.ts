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
