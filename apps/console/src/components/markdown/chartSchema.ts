import { z } from "zod";

export const ChartSeriesSchema = z.object({
  key: z.string().min(1),
  label: z.string().optional(),
});
export type ChartSeries = z.infer<typeof ChartSeriesSchema>;

export const ChartSpecSchema = z.object({
  type: z.enum(["bar", "line", "area", "pie"]),
  title: z.string().optional(),
  xKey: z.string().optional(),
  series: z.array(ChartSeriesSchema).min(1),
  data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).min(1),
});
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

export function parseChartSpec(raw: string): ChartSpec | null {
  try {
    const parsed = ChartSpecSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** CSV from a validated spec, using series keys (+ xKey first when present). */
export function chartToCsv(spec: ChartSpec): string {
  const xKey = spec.xKey ?? (spec.type === "pie" ? "name" : null);
  const keys = [...(xKey ? [xKey] : []), ...spec.series.map((s) => s.key)];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = keys.map(esc).join(",");
  const rows = spec.data.map((row) => keys.map((k) => esc(row[k])).join(","));
  return [header, ...rows].join("\n");
}
