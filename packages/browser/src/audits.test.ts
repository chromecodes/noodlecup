import { describe, expect, it } from "vitest";
import { buildA11yAuditReport } from "./audits.js";
import { BrowserMcpServer } from "./mcp-server.js";
import type { BrowserDriver } from "./types.js";

function makeFakeDriver(overrides: Partial<BrowserDriver> = {}): BrowserDriver {
  return {
    tabs: async () => [{ id: "tab-1", url: "http://127.0.0.1:5173", title: "App", active: true }],
    open: async (url) => ({ id: "tab-1", url, title: "App", active: true }),
    navigate: async () => ({ id: "tab-1", url: "http://127.0.0.1:5173", title: "App", active: true }),
    closeTab: async () => {},
    snapshot: async () => ({ tab: { id: "tab-1", url: "http://127.0.0.1:5173", title: "App", active: true }, nodes: [], text: "" }),
    screenshot: async () => ({ data: "", mimeType: "image/png" }),
    readMarkdown: async () => ({ url: "", title: "", markdown: "" }),
    extractTable: async () => ({ tables: [], lists: [], links: [], csv: "", json: "{}" }),
    click: async () => {},
    type: async () => {},
    select: async () => {},
    scroll: async () => {},
    pressKey: async () => {},
    wait: async () => ({ matched: true }),
    evalJs: async () => null,
    requestTakeover: async () => ({ reason: "manual", message: "", requestedAt: 0 }),
    close: async () => {},
    ...overrides,
  };
}

describe("buildA11yAuditReport", () => {
  it("reports missing title, missing lang, overflow, missing alt, unlabeled controls, duplicate IDs, and tiny tap targets", () => {
    const report = buildA11yAuditReport("http://localhost:5173", {
      title: "",
      lang: "",
      scrollWidth: 460,
      innerWidth: 390,
      missingAltImages: [{ selector: "img.hero", src: "/hero.png" }],
      unlabeledControls: [{ selector: "button.icon", tag: "button" }],
      duplicateIds: [{ id: "dup", count: 2 }],
      tinyTapTargets: [{ selector: "a.dot", width: 14, height: 14 }],
    });
    expect(report.viewport).toEqual({ width: 390, overflow: true, overflowPx: 70 });
    expect(report.errorCount).toBe(3); // missing-title, missing-alt, unlabeled-control
    expect(report.warningCount).toBe(4); // missing-lang, horizontal-overflow, duplicate-id, tiny-tap-target
    expect(report.issues.map((i) => i.rule)).toEqual([
      "missing-title",
      "missing-lang",
      "horizontal-overflow",
      "missing-alt",
      "unlabeled-control",
      "duplicate-id",
      "tiny-tap-target",
    ]);
  });

  it("returns zero issues for a clean document", () => {
    const report = buildA11yAuditReport("http://localhost:5173", {
      title: "Noodlecup",
      lang: "en",
      scrollWidth: 390,
      innerWidth: 390,
      missingAltImages: [],
      unlabeledControls: [],
      duplicateIds: [],
      tinyTapTargets: [],
    });
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.issues).toEqual([]);
  });
});

describe("MCP browser_preview_verify and browser_a11y_audit", () => {
  it("dispatches browser_preview_verify and browser_a11y_audit through BrowserMcpServer", async () => {
    const driver = makeFakeDriver({
      previewVerify: async (opts) => ({
        url: opts?.url ?? "http://127.0.0.1:5173",
        title: "Test App",
        captures: [
          { viewport: "desktop", theme: "dark", width: 1440, height: 900, overflow: false, overflowPx: 0, screenshotPath: "/tmp/d-dark.png" },
          { viewport: "mobile", theme: "light", width: 390, height: 844, overflow: true, overflowPx: 24, screenshotPath: "/tmp/m-light.png" },
        ],
        consoleErrors: [{ level: "error", text: "boom", timestamp: 1 }],
        networkErrors: [{ url: "http://127.0.0.1:5173/api/x", status: 500, timestamp: 2 }],
      }),
      a11yAudit: async () => buildA11yAuditReport("http://127.0.0.1:5173", {
        title: "Test App",
        lang: "en",
        scrollWidth: 390,
        innerWidth: 390,
        missingAltImages: [],
        unlabeledControls: [{ selector: "button.x", tag: "button" }],
        duplicateIds: [],
        tinyTapTargets: [],
      }),
    });
    const mcp = new BrowserMcpServer({
      policy: { allowLoopback: true },
      createDriver: () => driver,
    });
    try {
      const listRes = (await mcp.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as any;
      const names = listRes.result.tools.map((t: any) => t.name);
      expect(names).toContain("browser_preview_verify");
      expect(names).toContain("browser_a11y_audit");

      const pvRes = (await mcp.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "browser_preview_verify", arguments: { reload: true, viewports: ["desktop", "mobile"] } },
      })) as any;
      const pvData = JSON.parse(pvRes.result.content[0].text);
      expect(pvData.captures).toHaveLength(2);
      expect(pvData.captures[1].overflow).toBe(true);
      expect(pvData.consoleErrors).toHaveLength(1);
      expect(pvData.networkErrors).toHaveLength(1);

      const a11yRes = (await mcp.handleMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "browser_a11y_audit", arguments: {} },
      })) as any;
      const a11yData = JSON.parse(a11yRes.result.content[0].text);
      expect(a11yData.errorCount).toBe(1);
      expect(a11yData.issues[0].rule).toBe("unlabeled-control");
    } finally {
      await mcp.close();
    }
  });
});
