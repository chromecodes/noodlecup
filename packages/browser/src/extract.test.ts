import { describe, expect, it } from "vitest";
import {
  extractHtml,
  extractStructured,
  parseLinks,
  parseLists,
  parseTables,
  serializeCsv,
  tableToCsv,
} from "./extract.js";

const SAMPLE_HTML = `<!doctype html>
<html>
<head><title>Sample &amp; Demo</title></head>
<body>
  <h1>Report</h1>
  <p>Intro with <a href="https://example.com/a">Link A</a> and <a href="/relative?x=1&amp;y=2">Relative</a>.</p>
  <table>
    <caption>Quarterly &amp; Annual</caption>
    <thead><tr><th>Name</th><th>Value</th><th>Name</th></tr></thead>
    <tbody>
      <tr><td>Alpha</td><td>1,200</td><td>X</td></tr>
      <tr><td>Beta &lt;b&gt;</td><td>"quoted"</td><td>Y</td></tr>
    </tbody>
  </table>
  <ul aria-label="Features">
    <li>Fast</li>
    <li>Safe &amp; simple</li>
  </ul>
  <ol>
    <li>One</li>
    <li>Two</li>
  </ol>
</body>
</html>`;

describe("structured table extraction", () => {
  it("parses header columns, rows, captions and decodes entities", () => {
    const tables = parseTables(SAMPLE_HTML);
    expect(tables).toHaveLength(1);
    expect(tables[0]).toEqual({
      title: "Quarterly & Annual",
      columns: ["Name", "Value", "Name_2"],
      rows: [
        ["Alpha", "1,200", "X"],
        ["Beta <b>", '"quoted"', "Y"],
      ],
    });
  });

  it("handles colspan and rowspan grid expansion", () => {
    const tables = parseTables(`
      <table>
        <caption>Spans</caption>
        <thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>
        <tbody>
          <tr><td rowspan="2">x</td><td colspan="2">y</td></tr>
          <tr><td>z</td><td>w</td></tr>
        </tbody>
      </table>
    `);
    expect(tables[0]).toEqual({
      title: "Spans",
      columns: ["A", "B", "C"],
      rows: [
        ["x", "y", ""],
        ["x", "z", "w"],
      ],
    });
  });

  it("synthesizes column names when there is no header row and ignores scripts", () => {
    const tables = parseTables(`
      <div>
        <script>const html = "<table><tr><td>bad</td></tr></table>";</script>
        <table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>
      </div>
    `);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.columns).toEqual(["Column 1", "Column 2"]);
    expect(tables[0]!.rows).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("extracts multiple tables and handles tables without rows", () => {
    const tables = parseTables(`
      <table><tr><th>H</th></tr><tr><td>1</td></tr></table>
      <table><caption>Empty</caption></table>
      <table><tr><td>Only</td></tr></table>
    `);
    expect(tables).toHaveLength(2);
    expect(tables[0]!.columns).toEqual(["H"]);
    expect(tables[1]!.columns).toEqual(["Column 1"]);
  });
});

describe("list and link extraction", () => {
  it("extracts unordered and ordered lists with optional accessible titles", () => {
    const lists = parseLists(SAMPLE_HTML);
    expect(lists).toEqual([
      { title: "Features", items: ["Fast", "Safe & simple"] },
      { ordered: true, items: ["One", "Two"] },
    ]);
  });

  it("extracts links, resolves protocol-relative URLs and skips unsafe schemes", () => {
    const links = parseLinks(`
      <a href="https://example.com/a?x=1&amp;y=2"> Link <strong>A</strong> </a>
      <a href="/relative">Relative</a>
      <a href="//cdn.example.com/file">CDN</a>
      <a href="#section">Anchor</a>
      <a href="javascript:alert(1)">Bad JS</a>
      <a href="mailto:a@b.com">Mail</a>
      <a href="https://example.com/a?x=1&amp;y=2"><strong>Link A</strong></a>
      <a href="https://example.com/empty"></a>
      <a href="https://example.com/t" title="Titled"></a>
    `);
    expect(links).toEqual([
      { text: "Link A", url: "https://example.com/a?x=1&y=2" },
      { text: "Relative", url: "/relative" },
      { text: "CDN", url: "https://cdn.example.com/file" },
      { text: "https://example.com/empty", url: "https://example.com/empty" },
      { text: "Titled", url: "https://example.com/t" },
    ]);
  });
});

describe("CSV serialization and full extraction", () => {
  it("serializes CSV with RFC 4180 escaping", () => {
    expect(
      serializeCsv([
        ["name", "note"],
        ["a,b", 'say "hi"'],
        ["line\nbreak", ""],
      ]),
    ).toBe('name,note\n"a,b","say ""hi"""\n"line\nbreak",');

    expect(
      tableToCsv({
        columns: ["A", "B"],
        rows: [["1", "2"]],
      }),
    ).toBe("A,B\n1,2");
  });

  it("produces title, structured arrays, JSON and primary table CSV", () => {
    const result = extractHtml(SAMPLE_HTML);
    expect(result.title).toBe("Sample & Demo");
    expect(result.tables).toHaveLength(1);
    expect(result.lists).toHaveLength(2);
    expect(result.links.map((link) => link.url)).toContain("https://example.com/a");
    expect(result.csv).toBe(
      [
        "Name,Value,Name_2",
        'Alpha,"1,200",X',
        'Beta <b>,"""quoted""",Y',
      ].join("\n"),
    );
    const parsed = JSON.parse(result.json);
    expect(parsed).toEqual({
      title: "Sample & Demo",
      tables: result.tables,
      lists: result.lists,
      links: result.links,
    });
  });

  it("returns empty CSV and valid JSON when there is no table", () => {
    const result = extractHtml("<html><head><title>Plain</title></head><body><p>Hello</p></body></html>");
    expect(result.title).toBe("Plain");
    expect(result.tables).toEqual([]);
    expect(result.csv).toBe("");
    expect(JSON.parse(result.json)).toMatchObject({ title: "Plain", tables: [], lists: [], links: [] });
    expect(extractStructured("<p>no title</p>").title).toBeUndefined();
  });
});
