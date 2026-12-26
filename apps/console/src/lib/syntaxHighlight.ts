import hljs from "highlight.js/lib/common";

/** Maximum file size / line count we syntax-highlight synchronously so the viewer stays snappy. */
export const MAX_HIGHLIGHT_BYTES = 200_000;
export const MAX_HIGHLIGHT_LINES = 4_000;

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  css: "css",
  scss: "scss",
  less: "less",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cc: "cpp",
  cs: "csharp",
  php: "php",
  sql: "sql",
  diff: "diff",
  patch: "diff",
  graphql: "graphql",
  gql: "graphql",
};

/** Resolve a highlight.js language id from a file path, or `null` for plain text. */
export function detectHighlightLanguage(filePath: string): string | null {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  const lower = base.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "makefile") return "makefile";
  const dot = lower.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = lower.slice(dot + 1);
  const lang = EXT_TO_LANG[ext] ?? null;
  if (!lang) return null;
  return hljs.getLanguage(lang) ? lang : null;
}

/**
 * Highlight source code into safe HTML lines using `highlight.js`.
 * Falls back to `null` (caller renders plain escaped text) when the file is
 * too large or the language is unknown.
 */
export function highlightCodeToLines(
  content: string,
  filePath: string,
): { language: string; lines: string[] } | null {
  if (!content) return null;
  if (content.length > MAX_HIGHLIGHT_BYTES) return null;
  const language = detectHighlightLanguage(filePath);
  if (!language) return null;
  const lineCount = content.split("\n").length;
  if (lineCount > MAX_HIGHLIGHT_LINES) return null;
  try {
    const html = hljs.highlight(content, { language, ignoreIllegals: true }).value;
    return { language, lines: splitHighlightedHtmlIntoLines(html) };
  } catch {
    return null;
  }
}

/**
 * Split highlight.js HTML output on `\n` while balancing open `<span>` tags
 * across line boundaries so every rendered row is valid, self-contained HTML.
 */
export function splitHighlightedHtmlIntoLines(html: string): string[] {
  const rawLines = html.split("\n");
  const openTags: string[] = [];
  return rawLines.map((line) => {
    const prefix = openTags.join("");
    // Track opening and closing span tags on this line.
    const tagRe = /<\/?span(?:\s+class="[^"]*")?>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(line)) !== null) {
      const tag = match[0];
      if (tag.startsWith("</")) openTags.pop();
      else openTags.push(tag);
    }
    const suffix = "</span>".repeat(openTags.length);
    return prefix + line + suffix;
  });
}
