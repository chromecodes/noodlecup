/** Pure HTML text helpers shared by fetch, search and extraction. */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  middot: "\u00b7",
  bull: "\u2022",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  times: "\u00d7",
};

/** Decode common named and numeric HTML entities. Unknown entities stay intact. */
export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1] === "x" || entity[1] === "X";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Remove comment blocks and script/style/noscript contents. */
export function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
}

/** Strip all tags, decode entities and collapse whitespace to one line. */
export function stripTags(html: string): string {
  return collapseWhitespace(decodeHtmlEntities(stripNonContent(html).replace(/<[^>]*>/g, " ")));
}

/** Collapse all whitespace runs to single spaces and trim. */
export function collapseWhitespace(text: string): string {
  return text.replace(/[\s\u00a0]+/g, " ").trim();
}

/** Extract the document title (<title> or og:title), decoded and collapsed. */
export function extractHtmlTitle(html: string): string {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (titleMatch?.[1]) {
    const title = collapseWhitespace(decodeHtmlEntities(stripNonContent(titleMatch[1])));
    if (title) return title;
  }
  const ogMatch =
    html.match(/<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']*)["'][^>]*>/i) ??
    html.match(/<meta\b[^>]*content\s*=\s*["']([^"']*)["'][^>]*property\s*=\s*["']og:title["'][^>]*>/i);
  return ogMatch?.[1] ? collapseWhitespace(decodeHtmlEntities(ogMatch[1])) : "";
}

/**
 * Strip page chrome and convert HTML into readable Markdown. Pure and
 * dependency-free so it can be shared by fetch and the live browser driver.
 */
export function htmlToMarkdown(html: string): string {
  let out = stripNonContent(html);
  // Remove navigation/footer chrome that adds noise to agent context.
  out = out
    .replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = attrValue(tag, "alt");
    const src = attrValue(tag, "src");
    return src ? `![${decodeHtmlEntities(alt ?? "")}](${src})` : "";
  });
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, attrs: string, inner: string) => {
    const href = attrValue(`<a ${attrs}>`, "href");
    const label = stripTags(inner);
    if (!href || /^javascript:/i.test(href.trim())) return label;
    return label ? `[${label}](${href.trim()})` : "";
  });
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, level: string, inner: string) => {
    const text = stripTags(inner);
    return text ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : "\n";
  });
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_m, inner: string) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]*>/g, ""));
    return code.trim() ? `\n\n\`\`\`\n${code.trim()}\n\`\`\`\n\n` : "\n";
  });
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (_m, inner: string) => {
    const text = stripTags(inner);
    return text ? `\n- ${text}` : "";
  });
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote\s*>/gi, (_m, inner: string) => {
    const text = stripTags(inner);
    return text ? `\n\n> ${text}\n\n` : "\n";
  });
  out = out
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n")
    .replace(/<\/(p|div|section|article|main|tr|table|ul|ol|h[1-6]|pre|blockquote)\s*>/gi, "\n\n")
    .replace(/<(p|div|section|article|main|tr|ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  out = decodeHtmlEntities(out);
  // Normalize horizontal whitespace per line, then collapse blank lines.
  return out
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").replace(/^[ \t]+|[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Convert HTML to a single clean readable text block. */
export function htmlToText(html: string): string {
  const markdown = htmlToMarkdown(html);
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*>]\s+/gm, "")
    .replace(/```/g, "")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

function attrValue(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, "i");
  const match = tag.match(re);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}
