import { describe, expect, it } from "vitest";
import { sanitizeFilename, toCsv, toJsonPretty, toTsv, triggerDownload } from "./exportData.js";

describe("toCsv — RFC 4180", () => {
  it("joins cells with commas and rows with CRLF", () => {
    expect(toCsv([["a", "b"], ["c", "d"]])).toBe("a,b\r\nc,d");
  });

  it("quotes fields containing commas, quotes, CR or LF and doubles quotes", () => {
    expect(toCsv([['say "hi", now', "plain"]])).toBe('"say ""hi"", now",plain');
    expect(toCsv([["line1\nline2"]])).toBe('"line1\nline2"');
    expect(toCsv([["cr\rfield"]])).toBe('"cr\rfield"');
  });

  it("renders empty/missing cells as empty strings", () => {
    // [] → "", ["",""] → ",", ["x"] → "x", rows joined with CRLF.
    expect(toCsv([[], ["", ""], ["x"]])).toBe("\r\n,\r\nx");
  });

  it("neutralizes formula injection only when asked", () => {
    const rows = [["=SUM(A1:A2)", "+1", "-2", "@cmd", "safe"]];
    expect(toCsv(rows)).toBe("=SUM(A1:A2),+1,-2,@cmd,safe");
    expect(toCsv(rows, { neutralizeFormulas: true })).toBe("'=SUM(A1:A2),'+1,'-2,'@cmd,safe");
    // Neutralized quotes still get quoted when they contain separators.
    expect(toCsv([["=1,2"]], { neutralizeFormulas: true })).toBe('"\'=1,2"');
  });
});

describe("toTsv", () => {
  it("joins with tabs and newlines, flattening cell-internal whitespace", () => {
    expect(toTsv([["a", "b"], ["c\td", "e\nf"]])).toBe("a\tb\nc d\te f");
  });

  it("keeps numbers and symbols intact", () => {
    expect(toTsv([["=1", "42.5"]])).toBe("=1\t42.5");
  });
});

describe("toJsonPretty", () => {
  it("pretty-prints with 2-space indent", () => {
    expect(toJsonPretty({ a: 1, b: [1, 2] })).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  });

  it("handles null, strings and round-trips", () => {
    expect(toJsonPretty(null)).toBe("null");
    expect(JSON.parse(toJsonPretty({ x: "<script>" }))).toEqual({ x: "<script>" });
  });
});

describe("sanitizeFilename", () => {
  it("strips path separators and control characters", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(sanitizeFilename("ok name.csv")).toBe("ok name.csv");
    expect(sanitizeFilename("   ")).toBe("download");
    expect(sanitizeFilename("")).toBe("download");
  });
});

describe("triggerDownload — DOM-free safety", () => {
  it("returns false and never throws in a non-browser environment", () => {
    // node test environment: no document → honest false, no crash.
    expect(triggerDownload("x.csv", "a,b", "text/csv")).toBe(false);
    expect(triggerDownload("x.csv", new Blob(["a,b"]), "text/csv")).toBe(false);
  });
});
