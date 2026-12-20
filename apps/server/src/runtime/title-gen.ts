import type { ThreadEventRecord } from "@noodlecup/domain";

export const TITLE_FALLBACK = "New Thread";
const MAX_TITLE_CHARS = 60;
const MAX_TITLE_WORDS = 7;

/** Strip markdown fences/code, links, URLs, and syntax noise from raw text. */
function cleanMessageText(raw: string): string {
  let t = raw;
  t = t.replace(/```[\s\S]*?```/g, " "); // fenced code blocks
  t = t.replace(/`([^`\n]*)`/g, "$1"); // inline code -> content
  t = t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"); // links/images -> label
  t = t.replace(/https?:\/\/\S+/g, " "); // bare URLs
  t = t.replace(/^\s*[-*+]\s+/gm, " "); // list bullets
  t = t.replace(/[#>*_~|]+/g, " "); // headings, quotes, emphasis, tables
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Pure derivation of a concise thread title (3–7 words, max 60 chars) from the
 * first `user_message` in a thread's event list. Never throws: malformed or
 * missing payloads fall back to `"New Thread"`.
 */
export function deriveThreadTitle(events: ThreadEventRecord[]): string {
  const firstUser = events
    .filter((e) => e.type === "user_message")
    .sort((a, b) => a.seq - b.seq)[0];
  if (!firstUser) return TITLE_FALLBACK;

  let raw: unknown;
  try {
    raw = (JSON.parse(firstUser.payloadJson) as { text?: unknown }).text;
  } catch {
    return TITLE_FALLBACK;
  }
  if (typeof raw !== "string") return TITLE_FALLBACK;

  const cleaned = cleanMessageText(raw);
  if (!cleaned) return TITLE_FALLBACK;

  let words = cleaned.split(" ").filter(Boolean);
  if (words.length === 0) return TITLE_FALLBACK;
  words = words.slice(0, MAX_TITLE_WORDS);

  let title = words.join(" ");
  if (title.length > MAX_TITLE_CHARS) {
    // Truncate at a word boundary so the title never ends mid-word.
    let cut = title.slice(0, MAX_TITLE_CHARS - 1);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
    title = `${cut.trimEnd()}…`;
  }
  // Capitalize the first character for a title-case feel.
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return title;
}