import { describe, expect, it } from "vitest";
import {
  applyRefsInPage,
  clampSnapshotLimits,
  collectPageTreeInPage,
  extractFromPageHtml,
  htmlToMarkdown,
  markdownFromPageHtml,
  planSnapshot,
  refToSelector,
  snapshotFromTree,
  type RawDomNode,
} from "./dom-helpers.js";

const tree: RawDomNode = {
  tag: "#root",
  children: [
    {
      tag: "header",
      children: [
        { tag: "h1", text: "Welcome" },
        { tag: "button", text: "Sign in" },
      ],
    },
    {
      tag: "nav",
      ariaLabel: "Main nav",
      children: [{ tag: "a", href: "/docs", text: "Docs" }],
    },
    {
      tag: "main",
      children: [
        {
          tag: "form",
          children: [
            { tag: "input", inputType: "text", labelText: "Email", value: "user@example.com" },
            { tag: "input", inputType: "password", labelText: "Password", value: "top-secret-password" },
            { tag: "input", inputType: "checkbox", labelText: "Remember me", checked: true },
            { tag: "button", text: "Submit", disabled: true },
            { tag: "input", inputType: "hidden", value: "csrf-token" },
          ],
        },
        { tag: "ul", ariaLabel: "Items", children: [{ tag: "li", text: "One" }] },
        { tag: "table", children: [] },
      ],
    },
    { tag: "script", text: "const leaked = true;" },
    { tag: "div", ariaHidden: true, children: [{ tag: "button", text: "Hidden action" }] },
    { tag: "div", hidden: true, children: [{ tag: "button", text: "Also hidden" }] },
  ],
};

describe("refToSelector", () => {
  it("maps snapshot refs and bracket forms to data attributes, passing CSS through", () => {
    expect(refToSelector("e1")).toBe('[data-noodlecup-ref="e1"]');
    expect(refToSelector("e12")).toBe('[data-noodlecup-ref="e12"]');
    expect(refToSelector("[e3]")).toBe('[data-noodlecup-ref="e3"]');
    expect(refToSelector(" #submit ")).toBe(" #submit ");
    expect(refToSelector(".card > button")).toBe(".card > button");
  });
});

describe("snapshotFromTree / planSnapshot", () => {
  it("builds accessible role nodes, text lines and safe values", () => {
    const snapshot = snapshotFromTree(tree);
    const roles = snapshot.nodes.map((node) => `${node.ref}:${node.role}`);
    expect(roles).toContain("e1:banner");
    expect(roles).toContain("e2:heading");
    expect(roles).toContain("e3:button");
    expect(roles).toContain("e4:navigation");
    expect(roles).toContain("e5:link");
    expect(roles).toContain("e6:main");
    expect(roles).toContain("e7:form");
    expect(roles).toContain("e8:textbox");
    expect(roles).toContain("e9:textbox");
    expect(roles).toContain("e10:checkbox");
    expect(roles).toContain("e11:button");
    expect(roles).toContain("e12:list");
    expect(roles).toContain("e13:table");
    expect(snapshot.nodes).toHaveLength(13);

    const heading = snapshot.nodes.find((node) => node.role === "heading");
    expect(heading).toMatchObject({ ref: "e2", name: "Welcome", depth: 1 });
    const email = snapshot.nodes.find((node) => node.name === "Email");
    expect(email).toMatchObject({ role: "textbox", value: "user@example.com" });
    const password = snapshot.nodes.find((node) => node.name === "Password");
    expect(password).toMatchObject({ role: "textbox" });
    expect(password?.value).toBeUndefined();
    const remember = snapshot.nodes.find((node) => node.role === "checkbox");
    expect(remember).toMatchObject({ name: "Remember me", checked: true });
    const submit = snapshot.nodes.find((node) => node.role === "button" && node.name === "Submit");
    expect(submit).toMatchObject({ disabled: true });
    const link = snapshot.nodes.find((node) => node.role === "link");
    expect(link).toMatchObject({ name: "Docs", href: "/docs" });

    expect(snapshot.text).toContain('[e2] heading "Welcome"');
    expect(snapshot.text).toContain('[e8] textbox "Email" value="user@example.com"');
    expect(snapshot.text).toContain('[e11] button "Submit" disabled');
    expect(snapshot.text).toContain('[e5] link "Docs" href=/docs');
    expect(snapshot.text).not.toContain("top-secret-password");
    expect(snapshot.text).not.toContain("csrf-token");
    expect(snapshot.text).not.toContain("Hidden action");
    expect(snapshot.text).not.toContain("Also hidden");
    expect(snapshot.text).not.toContain("leaked");
  });

  it("returns ref paths aligned with tree child indexes and unique sequential refs", () => {
    const plan = planSnapshot(tree);
    expect(plan.refs).toHaveLength(plan.nodes.length);
    expect(new Set(plan.refs.map((item) => item.ref)).size).toBe(plan.refs.length);
    expect(plan.refs.slice(0, 5).map((item) => item.ref)).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    const submit = plan.nodes.find((node) => node.role === "button" && node.name === "Submit");
    expect(submit).toBeDefined();
    expect(plan.refs.find((item) => item.ref === submit!.ref)?.path).toEqual([2, 0, 3]);
    const link = plan.nodes.find((node) => node.role === "link");
    expect(plan.refs.find((item) => item.ref === link!.ref)?.path).toEqual([1, 0]);
  });

  it("clamps snapshot limits and respects maxNodes/maxDepth", () => {
    expect(clampSnapshotLimits({ maxNodes: 9999, maxDepth: 999 })).toEqual({ maxNodes: 500, maxDepth: 20 });
    expect(clampSnapshotLimits({ maxNodes: -4, maxDepth: 0 })).toEqual({ maxNodes: 1, maxDepth: 1 });
    expect(clampSnapshotLimits({ maxNodes: Number.NaN, maxDepth: Number.NaN })).toEqual({
      maxNodes: 120,
      maxDepth: 8,
    });
    const limited = snapshotFromTree(tree, { maxNodes: 2 });
    expect(limited.nodes).toHaveLength(2);
    // maxDepth is clamped to a minimum of 1, so depth-1 children are included but deeper nodes are not.
    const shallow = snapshotFromTree(tree, { maxDepth: 0 });
    expect(shallow.nodes.every((node) => node.depth <= 1)).toBe(true);
    expect(shallow.nodes.some((node) => node.depth === 1)).toBe(true);
    expect(shallow.nodes.map((node) => node.role)).toEqual([
      "banner",
      "heading",
      "button",
      "navigation",
      "link",
      "main",
      "form",
      "list",
      "table",
    ]);
  });
});

describe("markdown & table helpers", () => {
  it("converts page HTML to markdown", () => {
    const html = `
      <main>
        <h1>Hello</h1>
        <p>Read <a href="https://example.com/docs">the docs</a>.</p>
        <ul><li>One</li><li>Two</li></ul>
        <pre><code>const x = 1;</code></pre>
      </main>`;
    const result = markdownFromPageHtml({ html, title: "Test Page", url: "https://example.com/" });
    expect(result.url).toBe("https://example.com/");
    expect(result.title).toBe("Test Page");
    expect(result.markdown).toContain("# Hello");
    expect(result.markdown).toContain("[the docs](https://example.com/docs)");
    expect(result.markdown).toContain("- One");
    expect(result.markdown).toContain("const x = 1;");
    expect(htmlToMarkdown("<p>Plain <strong>text</strong></p>")).toContain("Plain text");
  });

  it("extracts tables, lists and links from page HTML with title fallback", () => {
    const html = `
      <html>
        <head><title>Pricing</title></head>
        <body>
          <table>
            <caption>Prices</caption>
            <tr><th>Name</th><th>Price</th></tr>
            <tr><td>Widget</td><td>5</td></tr>
          </table>
          <ul><li>Alpha</li><li>Beta</li></ul>
          <a href="https://example.com/docs">Docs</a>
        </body>
      </html>`;
    const result = extractFromPageHtml(html);
    expect(result.title).toBe("Pricing");
    expect(result.tables).toHaveLength(1);
    expect(result.tables[0]).toMatchObject({
      title: "Prices",
      columns: ["Name", "Price"],
      rows: [["Widget", "5"]],
    });
    expect(result.csv).toBe("Name,Price\nWidget,5");
    expect(result.lists[0]?.items).toEqual(["Alpha", "Beta"]);
    expect(result.links[0]).toEqual({ text: "Docs", url: "https://example.com/docs" });
    expect(JSON.parse(result.json).tables).toHaveLength(1);

    const fallback = extractFromPageHtml("<main><table><tr><td>A</td></tr></table></main>", "Fallback title");
    expect(fallback.title).toBe("Fallback title");
  });

  it("keeps page-injection functions self-contained and injectable", () => {
    expect(typeof collectPageTreeInPage).toBe("function");
    expect(typeof applyRefsInPage).toBe("function");
    expect(collectPageTreeInPage.toString()).not.toMatch(/RawDomNode|import_|require\(/);
    expect(applyRefsInPage.toString()).not.toMatch(/SnapshotRefPath|import_|require\(/);
    // They must be serializable into a chrome.scripting.executeScript call.
    expect(new Function(`return (${collectPageTreeInPage.toString()})`)()).toBeInstanceOf(Function);
    expect(new Function(`return (${applyRefsInPage.toString()})`)()).toBeInstanceOf(Function);
  });
});
