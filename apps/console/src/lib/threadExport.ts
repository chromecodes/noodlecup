import type { TimelineItem } from "./timeline.js";

/**
 * Client-side thread export builders (blueprint §4.4.6 fallback). Used when
 * the server's `GET /api/threads/:id/export` route is unavailable (404/501):
 * the already-loaded timeline items are rendered to Markdown / JSON here so
 * export keeps working offline. Pure string builders — no DOM.
 */

export type ThreadExportFormat = "md" | "json";

function toolBlock(item: Extract<TimelineItem, { kind: "tool" }>): string {
  const lines = [`### Tool · ${item.name}`];
  if (item.error) {
    lines.push("", "```", `error: ${item.error}`, "```");
  } else if (item.output !== undefined && item.output.trim().length > 0) {
    lines.push("", "```", item.output.trim(), "```");
  } else if (!item.done) {
    lines.push("", "_running…_");
  }
  lines.push("");
  return lines.join("\n");
}

/** Folded timeline items → readable Markdown document. */
export function timelineToMarkdown(title: string, items: readonly TimelineItem[]): string {
  const lines: string[] = [`# ${title.trim() || "Untitled thread"}`, ""];
  for (const item of items) {
    switch (item.kind) {
      case "user":
        lines.push("## User", "", item.text, "");
        break;
      case "assistant":
        if (item.text.trim().length > 0) lines.push("## Assistant", "", item.text, "");
        break;
      case "thinking":
        if (item.text.trim().length > 0) lines.push("### Thinking", "", item.text, "");
        break;
      case "tool":
        lines.push(toolBlock(item));
        break;
      case "permission":
        lines.push(
          `### Permission · ${item.title}${item.decision ? ` (${item.decision})` : ""}`,
          "",
        );
        break;
      case "error":
        lines.push(`**Error:** ${item.message}`, "");
        break;
      case "compaction":
        lines.push(`---`, ``, `_Context compaction: ${item.status}${item.error ? ` (${item.error})` : ""}_`, ``, "");
        break;
      case "handoff":
        lines.push(`---`, ``, `_Handoff to ${item.profileName}_`, ``, "");
        break;
    }
  }
  return lines.join("\n");
}

/** Thread metadata + raw timeline items → pretty-printed JSON. */
export function timelineToJson(threadId: string, title: string, items: readonly TimelineItem[]): string {
  return JSON.stringify(
    {
      threadId,
      title,
      exportedAt: new Date().toISOString(),
      items: items.map((item) => ({ ...item })),
    },
    null,
    2,
  );
}

/** Safe download filename: slugified title + format extension. */
export function exportFileName(title: string, format: ThreadExportFormat): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${slug.length > 0 ? slug : "thread"}.${format === "md" ? "md" : "json"}`;
}

/** MIME type for a download triggered by `triggerDownload`. */
export function exportMimeType(format: ThreadExportFormat): string {
  return format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
}
