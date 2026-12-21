import { describe, expect, it } from "vitest";
import { chartToCsv, parseChartSpec } from "./chartSchema.js";

describe("parseChartSpec", () => {
  it("accepts a valid bar chart", () => {
    const spec = parseChartSpec(JSON.stringify({ type: "bar", title: "Sales", xKey: "month", series: [{ key: "total" }], data: [{ month: "Jan", total: 3 }] }));
    expect(spec).toMatchObject({ type: "bar", title: "Sales", xKey: "month" });
  });
  it("rejects invalid type, empty series/data, and malformed JSON", () => {
    expect(parseChartSpec(JSON.stringify({ type: "scatter", series: [{ key: "a" }], data: [{ a: 1 }] }))).toBeNull();
    expect(parseChartSpec(JSON.stringify({ type: "bar", series: [], data: [{ a: 1 }] }))).toBeNull();
    expect(parseChartSpec(JSON.stringify({ type: "bar", series: [{ key: "a" }], data: [] }))).toBeNull();
    expect(parseChartSpec("{not json")).toBeNull();
  });
  it("chartToCsv quotes values containing commas", () => {
    const spec = parseChartSpec(JSON.stringify({ type: "line", xKey: "label", series: [{ key: "v" }], data: [{ label: "a,b", v: 1 }] }))!;
    expect(chartToCsv(spec)).toBe('label,v\n"a,b",1');
  });
});
