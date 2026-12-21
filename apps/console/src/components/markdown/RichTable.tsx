import type { ReactNode } from "react";
import { CopyButton } from "../CopyButton.js";

export interface RichTableProps {
  /** Extracted rows (header first when present). */
  rows: string[][];
  children?: ReactNode;
}

const csvEsc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function tableToCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvEsc).join(",")).join("\n");
}

export function tableToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return "";
  const esc = (v: string) => v.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const [head, ...rest] = rows;
  const lines = [
    `| ${head!.map(esc).join(" | ")} |`,
    `| ${head!.map(() => "---").join(" | ")} |`,
    ...rest.map((r) => `| ${r.map(esc).join(" | ")} |`),
  ];
  return lines.join("\n");
}

export function RichTable({ rows, children }: RichTableProps) {
  return (
    <div className="group/table relative my-2">
      <div className="mb-1 flex items-center gap-1.5 opacity-0 transition group-hover/table:opacity-100">
        <CopyButton text={tableToCsv(rows)} label="Copy CSV" showLabel />
        <CopyButton text={tableToMarkdown(rows)} label="Copy Markdown" showLabel />
      </div>
      <div className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border-hairline)]">
        <table className="w-full border-collapse text-[0.88em] [&_tbody_tr:hover]:bg-[var(--state-hover)] [&_td]:border-[var(--border-hairline)] [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border-[var(--border-hairline)] [&_th]:bg-[var(--surface-recessed)] [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_thead_th]:sticky [&_thead_th]:top-0">
          {children}
        </table>
      </div>
    </div>
  );
}
