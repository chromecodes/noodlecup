import { describe, expect, it } from "vitest";
import type { McpPresetRecord, McpServerRecordExtended } from "./connectionsTypes.js";
import {
  deriveOauthHealthBadge,
  describePresetAuth,
  filterPresetsByQuery,
  findMatchingServerForPreset,
  formatTokenExpiry,
  summarizeIntegrationStatus,
} from "./mcpOauthUi.js";

function makePreset(overrides: Partial<McpPresetRecord> = {}): McpPresetRecord {
  return {
    id: "notion",
    name: "Notion",
    description: "Search and update Notion pages.",
    category: "comms-productivity",
    transport: "http",
    command: null,
    args: [],
    url: "https://mcp.notion.com/mcp",
    envNames: [],
    headerNames: [],
    docsUrl: "https://developers.notion.com/docs/mcp",
    authKind: "oauth_auto",
    oauthScopes: [],
    oauthNotes: null,
    ...overrides,
  };
}

function makeServer(overrides: Partial<McpServerRecordExtended> = {}): McpServerRecordExtended {
  return {
    id: "srv-1",
    actorId: "local-user",
    name: "Notion",
    transport: "http",
    command: null,
    args: [],
    url: "https://mcp.notion.com/mcp",
    envNames: [],
    enabled: true,
    scope: "global",
    projectId: null,
    builtinId: null,
    headerNames: [],
    oauthClientId: null,
    oauthScopes: [],
    oauthAuthUrl: null,
    oauthTokenUrl: null,
    oauthConnected: false,
    oauthIssuer: null,
    oauthRegistrationUrl: null,
    oauthRevocationUrl: null,
    oauthResourceUrl: null,
    oauthLastError: null,
    oauthLastTestedAt: null,
    lastToolCount: null,
    allowedTools: null,
    deniedTools: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("mcpOauthUi helpers", () => {
  it("maps OAuth health states to honest badge labels and variants", () => {
    expect(deriveOauthHealthBadge("connected")).toEqual({ label: "Connected", variant: "success" });
    expect(deriveOauthHealthBadge("expiring_soon")).toEqual({ label: "Expiring soon", variant: "warning" });
    expect(deriveOauthHealthBadge("expired")).toEqual({ label: "Expired", variant: "warning" });
    expect(deriveOauthHealthBadge("needs_reauth")).toEqual({ label: "Needs sign-in", variant: "destructive" });
    expect(deriveOauthHealthBadge("configured")).toEqual({ label: "Configured", variant: "outline" });
    expect(deriveOauthHealthBadge(null, false)).toEqual({ label: "Not connected", variant: "muted" });
    expect(deriveOauthHealthBadge(undefined, true)).toEqual({ label: "Connected", variant: "success" });
  });

  it("formats token expiry honestly without fabricating missing values", () => {
    const now = 1_000_000;
    expect(formatTokenExpiry(null, now)).toBe("Unknown");
    expect(formatTokenExpiry(now - 5_000, now)).toBe("Expired");
    expect(formatTokenExpiry(now + 20_000, now)).toBe("Expires in <1m");
    expect(formatTokenExpiry(now + 42 * 60_000, now)).toBe("Expires in 42m");
    expect(formatTokenExpiry(now + 6 * 3_600_000, now)).toBe("Expires in 6h");
    expect(formatTokenExpiry(now + 5 * 24 * 3_600_000, now)).toBe("Expires in 5d");
  });

  it("describes preset auth kinds purely from metadata", () => {
    expect(describePresetAuth(makePreset({ authKind: "oauth_auto" })).label).toBe("1-click OAuth");
    expect(describePresetAuth(makePreset({ authKind: "oauth_manual", oauthNotes: "Custom note" }))).toEqual({
      label: "OAuth App",
      variant: "warning",
      hint: "Custom note",
    });
    expect(describePresetAuth(makePreset({ authKind: "api_key", transport: "stdio", envNames: ["K"] })).label).toBe(
      "API Key",
    );
    expect(describePresetAuth(makePreset({ authKind: "local_creds" })).label).toBe("Local Creds");
    expect(describePresetAuth(makePreset({ authKind: "none" })).label).toBe("No Auth");
  });

  it("matches installed servers by name, URL, or stdio package args while ignoring builtins", () => {
    const builtin = makeServer({ id: "b", builtinId: "browser", name: "Notion" });
    const httpMatch = makeServer({ id: "s1", name: "My Workspace", url: "https://mcp.notion.com/mcp/" });
    expect(findMatchingServerForPreset(makePreset(), [builtin, httpMatch])?.id).toBe("s1");

    const obsidianPreset = makePreset({
      id: "obsidian",
      name: "Obsidian",
      transport: "stdio",
      url: null,
      command: "npx",
      args: ["-y", "@swarogan/obsidian-mcp-rest"],
    });
    const obsidianSrv = makeServer({
      id: "s2",
      name: "Vault",
      transport: "stdio",
      url: null,
      command: "npx",
      args: ["-y", "@swarogan/obsidian-mcp-rest"],
    });
    expect(findMatchingServerForPreset(obsidianPreset, [obsidianSrv])?.id).toBe("s2");
  });

  it("filters presets case-insensitively and summarizes status honestly", () => {
    const presets = [
      makePreset(),
      makePreset({ id: "obsidian", name: "Obsidian", description: "Local markdown vault" }),
    ];
    expect(filterPresetsByQuery(presets, "vault").map((p) => p.id)).toEqual(["obsidian"]);
    expect(filterPresetsByQuery(presets, " ").length).toBe(2);

    expect(summarizeIntegrationStatus(null)).toBe("Not added");
    expect(summarizeIntegrationStatus(makeServer({ lastToolCount: 12, oauthConnected: true }))).toBe("12 tools");
    expect(summarizeIntegrationStatus(makeServer({ enabled: false, lastToolCount: 1 }))).toBe("Disabled · 1 tool");
  });
});
