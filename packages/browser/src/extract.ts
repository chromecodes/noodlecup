import type { ExtractResult, StructuredLink, StructuredList, StructuredTable } from "./types.js";
import { collapseWhitespace, decodeHtmlEntities, extractHtmlTitle, stripNonContent, stripTags } from "./html.js";

export interface ExtractedContent {
  title?: string;
  tables: StructuredTable[];
  lists: StructuredList[];
  links: StructuredLink[];
}

function cleanText(html: string): string {
  return collapseWhitespace(stripTags(html));
}

function getAttr(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

/** Return the inner HTML of every balanced top-level `<tag>...</tag>` block. */
function findBlocks(html: string, tag: string): string[] {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (match[1] !== "/") {
      if (depth === 0) start = re.lastIndex;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        blocks.push(html.slice(start, match.index));
        start = -1;
      }
    }
  }
  return blocks;
}

interface RawCell {
  text: string;
  header: boolean;
  colspan: number;
  rowspan: number;
}

interface RawRow {
  cells: RawCell[];
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 1000) : fallback;
}

function parseTableRows(tableHtml: string): RawRow[] {
  const rows: RawRow[] = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(tableHtml))) {
    const cells: RawCell[] = [];
    const cellRe = /<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1] ?? ""))) {
      const tagName = (cellMatch[1] ?? "td").toLowerCase();
      const attrs = cellMatch[2] ?? "";
      cells.push({
        text: cleanText(cellMatch[3] ?? ""),
        header: tagName === "th",
        colspan: parsePositiveInt(getAttr(attrs, "colspan"), 1),
        rowspan: parsePositiveInt(getAttr(attrs, "rowspan"), 1),
      });
    }
    if (cells.length > 0) rows.push({ cells });
  }
  return rows;
}

function buildGrid(rawRows: RawRow[]): string[][] {
  const grid: string[][] = [];
  const spans: Array<{ col: number; text: string; remaining: number }> = [];

  for (const raw of rawRows) {
    const row: string[] = [];
    let col = 0;
    const fillPending = () => {
      for (;;) {
        const span = spans.find((item) => item.col === col && item.remaining > 0);
        if (!span) break;
        row[col] = span.text;
        span.remaining -= 1;
        col += 1;
      }
    };

    fillPending();
    for (const cell of raw.cells) {
      fillPending();
      for (let i = 0; i < cell.colspan; i += 1) {
        const value = i === 0 ? cell.text : "";
        row[col] = value;
        if (cell.rowspan > 1) {
          spans.push({ col, text: value, remaining: cell.rowspan - 1 });
        }
        col += 1;
      }
    }
    fillPending();
    // Drop exhausted spans at the end of the row.
    for (let i = spans.length - 1; i >= 0; i -= 1) {
      if ((spans[i]?.remaining ?? 0) <= 0) spans.splice(i, 1);
    }
    grid.push(row);
  }
  return grid;
}

function uniqueColumns(rawColumns: string[], width: number): string[] {
  const out: string[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < width; i += 1) {
    const base = collapseWhitespace(rawColumns[i] ?? "") || `Column ${i + 1}`;
    const previous = seen.get(base) ?? 0;
    seen.set(base, previous + 1);
    out.push(previous === 0 ? base : `${base}_${previous + 1}`);
  }
  return out;
}

/** Pure parser: extract every HTML `<table>` into columns + rows. */
export function parseTables(html: string): StructuredTable[] {
  const source = stripNonContent(html);
  const tables: StructuredTable[] = [];
  for (const block of findBlocks(source, "table")) {
    const captionMatch = block.match(/<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/i);
    const title = captionMatch?.[1] ? cleanText(captionMatch[1]) : "";
    const withoutCaption = block.replace(/<caption\b[^>]*>[\s\S]*?<\/caption\s*>/gi, " ");
    const rawRows = parseTableRows(withoutCaption);
    if (rawRows.length === 0) continue;

    const grid = buildGrid(rawRows);
    const first = rawRows[0]!;
    const firstIsHeader = first.cells.some((cell) => cell.header);
    const width = grid.reduce((max, row) => Math.max(max, row.length), 0);
    if (width === 0) continue;

    let rawColumns: string[];
    let dataRows: string[][];
    if (firstIsHeader) {
      rawColumns = grid[0] ?? [];
      dataRows = grid.slice(1);
    } else {
      rawColumns = Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
      dataRows = grid;
    }
    const columns = uniqueColumns(rawColumns, width);
    const rows = dataRows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ""));
    tables.push({
      ...(title ? { title } : {}),
      columns,
      rows,
    });
  }
  return tables;
}

function removeNestedLists(html: string): string {
  const re = /<(\/?)(ul|ol)\b[^>]*>/gi;
  let out = "";
  let depth = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (match[1] !== "/") {
      if (depth === 0) {
        out += html.slice(cursor, match.index);
        cursor = match.index;
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) cursor = re.lastIndex;
    }
  }
  if (depth === 0) out += html.slice(cursor);
  return out;
}

function topLevelListItems(innerHtml: string): string[] {
  const re = /<(\/?)(li|ul|ol)\b[^>]*>/gi;
  const items: string[] = [];
  let nestedListDepth = 0;
  let itemStart = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(innerHtml))) {
    const closing = match[1] === "/";
    const tag = (match[2] ?? "").toLowerCase();
    if (tag === "ul" || tag === "ol") {
      if (closing) nestedListDepth = Math.max(0, nestedListDepth - 1);
      else nestedListDepth += 1;
      continue;
    }
    if (nestedListDepth > 0) continue;
    if (closing) {
      if (itemStart >= 0) {
        items.push(innerHtml.slice(itemStart, match.index));
        itemStart = -1;
      }
    } else if (itemStart < 0) {
      itemStart = re.lastIndex;
    }
  }
  return items;
}

interface ListBlock {
  ordered: boolean;
  attrs: string;
  inner: string;
}

function findListBlocks(html: string): ListBlock[] {
  const re = /<(\/?)(ul|ol)\b([^>]*)>/gi;
  const blocks: ListBlock[] = [];
  let depth = 0;
  let start = -1;
  let ordered = false;
  let attrs = "";
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (match[1] !== "/") {
      if (depth === 0) {
        start = re.lastIndex;
        ordered = (match[2] ?? "").toLowerCase() === "ol";
        attrs = match[3] ?? "";
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        blocks.push({ ordered, attrs, inner: html.slice(start, match.index) });
        start = -1;
      }
    }
  }
  return blocks;
}

/** Pure parser: extract ordered and unordered lists as structured items. */
export function parseLists(html: string): StructuredList[] {
  const source = stripNonContent(html);
  const lists: StructuredList[] = [];
  for (const block of findListBlocks(source)) {
    const items = topLevelListItems(block.inner)
      .map((itemHtml) => cleanText(removeNestedLists(itemHtml)))
      .filter((item) => item.length > 0);
    if (items.length === 0) continue;
    const titleAttr = getAttr(block.attrs, "aria-label") ?? getAttr(block.attrs, "title");
    const title = titleAttr ? collapseWhitespace(decodeHtmlEntities(titleAttr)) : "";
    lists.push({
      ...(title ? { title } : {}),
      ...(block.ordered ? { ordered: true } : {}),
      items,
    });
  }
  return lists;
}

/** Pure parser: extract HTTP(S)/relative links with visible text. */
export function parseLinks(html: string): StructuredLink[] {
  const source = stripNonContent(html);
  const links: StructuredLink[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(source))) {
    const attrs = match[1] ?? "";
    const rawHref = getAttr(attrs, "href");
    if (!rawHref) continue;
    let href = decodeHtmlEntities(rawHref).trim();
    if (!href || href.startsWith("#") || /^(?:javascript|mailto|tel|data|blob):/i.test(href)) continue;
    if (href.startsWith("//")) href = `https:${href}`;
    if (/^https?:/i.test(href)) {
      try {
        href = new URL(href).toString();
      } catch {
        continue;
      }
    }
    const rawLabel = cleanText(match[2] ?? "");
    const titleAttr = getAttr(attrs, "title") ?? getAttr(attrs, "aria-label");
    const label = rawLabel || (titleAttr ? collapseWhitespace(decodeHtmlEntities(titleAttr)) : "") || href;
    const key = `${href}\u0000${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ text: label, url: href });
    if (links.length >= 1000) break;
  }
  return links;
}

/** Serialize a 2D array to RFC 4180-style CSV. */
export function serializeCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const text = value === undefined || value === null ? "" : String(value);
          return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(","),
    )
    .join("\n");
}

/** Serialize one structured table (header row + data rows) to CSV. */
export function tableToCsv(table: StructuredTable): string {
  return serializeCsv([table.columns, ...table.rows]);
}

/** Pure structured extraction from an HTML string. */
export function extractStructured(html: string): ExtractedContent {
  const title = extractHtmlTitle(html);
  return {
    ...(title ? { title } : {}),
    tables: parseTables(html),
    lists: parseLists(html),
    links: parseLinks(html),
  };
}

/**
 * Full extraction result: structured tables/lists/links plus CSV (primary
 * table) and pretty JSON snapshots ready for MCP tool output.
 */
export function extractHtml(html: string): ExtractResult {
  const structured = extractStructured(html);
  const primaryTable = structured.tables[0];
  return {
    ...(structured.title ? { title: structured.title } : {}),
    tables: structured.tables,
    lists: structured.lists,
    links: structured.links,
    csv: primaryTable ? tableToCsv(primaryTable) : "",
    json: JSON.stringify(structured, null, 2),
  };
}
