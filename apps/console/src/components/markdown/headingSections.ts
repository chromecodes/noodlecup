export interface HeadingSection {
  /** Heading text (inline markdown stripped for display in the toggle row). */
  heading?: { level: 2 | 3; title: string };
  source: string;
}

const HEADING_RE = /^(#{2,3})\s+(.+?)\s*#*\s*$/;

export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/~~(.*?)~~/g, "$1")
    .trim();
}

/**
 * Split markdown into sections at H2/H3 headings (outside fenced code).
 * The leading section (before the first such heading) has no heading.
 */
export function splitMarkdownByHeadings(markdown: string): HeadingSection[] {
  const sections: HeadingSection[] = [];
  let current: HeadingSection = { source: "" };
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence ? line.match(HEADING_RE) : null;
    if (m) {
      if (current.source || current.heading) sections.push(current);
      current = { heading: { level: m[1]!.length as 2 | 3, title: stripInlineMarkdown(m[2]!) }, source: "" };
    } else {
      current.source += (current.source ? "\n" : "") + line;
    }
  }
  if (current.source || current.heading) sections.push(current);
  return sections.length > 0 ? sections : [{ source: markdown }];
}
