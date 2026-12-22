import { Download, FileJson, Table2, X } from "lucide-react";
import type { ExtractResult, StructuredTable } from "@noodlecup/browser";
import { toCsv, toTsv, toJsonPretty, triggerDownload } from "../../lib/exportData.js";
import { Button } from "../ui/button.js";
import { ChartBlock } from "../markdown/ChartBlock.js";
import { RichTable } from "../markdown/RichTable.js";

export interface ExtractionResultCardProps {
  /** Extraction payload from the browser agent; `null` renders nothing. */
  result: ExtractResult | null;
  onClose?: () => void;
  /** Optional heading (defaults to "Extraction results"). */
  title?: string;
}

/** Header row + data rows — the shape `RichTable` expects. */
function rowsOf(table: StructuredTable): string[][] {
  return [table.columns, ...table.rows];
}

function parseNumeric(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const n = Number(trimmed.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Column indexes that look numeric: at least two finite values and ≥70%
 * numeric density among non-empty cells.
 */
function numericColumnIndices(table: StructuredTable): number[] {
  const out: number[] = [];
  table.columns.forEach((_col, idx) => {
    let numeric = 0;
    let nonEmpty = 0;
    for (const row of table.rows) {
      const parsed = parseNumeric(row[idx] ?? "");
      if (parsed !== null) numeric += 1;
      if ((row[idx] ?? "").trim().length > 0) nonEmpty += 1;
    }
    if (numeric >= 2 && nonEmpty > 0 && numeric / nonEmpty >= 0.7) out.push(idx);
  });
  return out;
}

const CHART_ROW_LIMIT = 50;

/**
 * Bar-chart spec (ChartBlock `code` JSON) for the table's numeric columns, or
 * `null` when nothing is plottable. First column becomes the category axis.
 */
export function chartCodeForTable(table: StructuredTable): string | null {
  if (table.columns.length < 2 || table.rows.length < 1) return null;
  const numeric = numericColumnIndices(table).filter((idx) => idx > 0);
  if (numeric.length === 0) return null;
  const xKey = table.columns[0] ?? "x";
  const series = numeric.map((idx) => ({ key: table.columns[idx] ?? `col${idx}` }));
  const data = table.rows.slice(0, CHART_ROW_LIMIT).map((row) => {
    const record: Record<string, string | number | null> = {};
    record[xKey] = row[0] ?? "";
    for (const idx of numeric) {
      const key = table.columns[idx] ?? `col${idx}`;
      const parsed = parseNumeric(row[idx] ?? "");
      record[key] = parsed;
    }
    return record;
  });
  const spec = {
    type: "bar",
    ...(table.title ? { title: table.title } : {}),
    xKey,
    series,
    data,
  };
  return JSON.stringify(spec);
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function downloadRows(base: string, rows: string[][], kind: "csv" | "tsv"): void {
  const content = kind === "csv" ? toCsv(rows) : toTsv(rows);
  triggerDownload(`${base}.${kind}`, content, kind === "csv" ? "text/csv" : "text/tab-separated-values");
}

/**
 * Extraction results card (browser-agent Phase 4): renders each extracted
 * table through the shared `RichTable`, adds a `ChartBlock` bar chart when
 * numeric columns are present, and offers CSV/TSV/JSON downloads built from
 * the pure `exportData` helpers. Strict OKLCH theme vars only.
 */
export function ExtractionResultCard({ result, onClose, title }: ExtractionResultCardProps) {
  if (!result) return null;
  const tables = result.tables ?? [];
  const jsonBase = safeParseJson(result.json);

  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
      <div className="flex items-center gap-2">
        <Table2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--foreground)]">
          {title ?? "Extraction results"}
          {result.title ? <span className="ml-1.5 font-normal text-[var(--muted-foreground)]">— {result.title}</span> : null}
        </span>
        <Button
          variant="outline"
          size="xs"
          onClick={() => triggerDownload("extraction.json", toJsonPretty(jsonBase), "application/json")}
          aria-label="Download extraction as JSON"
        >
          <FileJson className="h-3 w-3" />
          <span>JSON</span>
        </Button>
        {onClose ? (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close extraction results">
            <X className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {tables.length === 0 ? (
        <p className="text-[11px] text-[var(--muted-foreground)]">
          No tables found in this extraction — the JSON download still contains everything captured.
        </p>
      ) : null}

      {tables.map((table, tableIdx) => {
        const rows = rowsOf(table);
        const base = `table-${tableIdx + 1}-${(table.title ?? "data").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "data"}`;
        const chartCode = chartCodeForTable(table);
        return (
          <div key={`${table.title ?? "table"}-${tableIdx}`} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--muted-foreground)]">
                {table.title ?? `Table ${tableIdx + 1}`}
                <span className="ml-1.5 font-normal text-[var(--subtle-foreground)]">
                  {table.rows.length} rows × {table.columns.length} cols
                </span>
              </span>
              <Button variant="ghost" size="xs" onClick={() => downloadRows(base, rows, "csv")} aria-label="Download table as CSV">
                <Download className="h-3 w-3" />
                <span>CSV</span>
              </Button>
              <Button variant="ghost" size="xs" onClick={() => downloadRows(base, rows, "tsv")} aria-label="Download table as TSV">
                <Download className="h-3 w-3" />
                <span>TSV</span>
              </Button>
            </div>
            <RichTable rows={rows} />
            {chartCode ? <ChartBlock code={chartCode} /> : null}
          </div>
        );
      })}

      {result.lists.length > 0 ? (
        <div className="flex flex-col gap-1">
          {result.lists.map((list, idx) => (
            <div key={`list-${idx}`} className="text-[11px] text-[var(--muted-foreground)]">
              <span className="font-medium text-[var(--foreground)]">{list.title ?? `List ${idx + 1}`}</span>
              <span className="ml-1.5 text-[var(--subtle-foreground)]">({list.items.length} items)</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
