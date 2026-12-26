import { describe, expect, it } from "vitest";
import {
  canToggleEnabled,
  isKnownPermission,
  permissionChip,
  permissionChips,
  PERMISSION_DESCRIPTIONS,
  PERMISSION_RISKS,
  PLUGIN_PERMISSIONS,
  requiresApproval,
  riskTone,
  trustLevelMeta,
} from "./pluginTrust.js";

describe("isKnownPermission", () => {
  it("accepts every SDK allowlist entry", () => {
    for (const permission of PLUGIN_PERMISSIONS) {
      expect(isKnownPermission(permission)).toBe(true);
    }
  });

  it("rejects unknown strings", () => {
    expect(isKnownPermission("fs:root")).toBe(false);
    expect(isKnownPermission("")).toBe(false);
    expect(isKnownPermission("ui:module ")).toBe(false);
  });
});

describe("permission metadata coverage", () => {
  it("every known permission has a description and a risk", () => {
    for (const permission of PLUGIN_PERMISSIONS) {
      expect(PERMISSION_DESCRIPTIONS[permission]).toBeTruthy();
      expect(["low", "medium", "high"]).toContain(PERMISSION_RISKS[permission]);
    }
  });

  it("high-risk permissions are the powerful ones", () => {
    expect(PERMISSION_RISKS["api:routes"]).toBe("high");
    expect(PERMISSION_RISKS["fs:project"]).toBe("high");
    expect(PERMISSION_RISKS["ui:module"]).toBe("low");
  });
});

describe("riskTone", () => {
  it("maps risk to honest badge tones", () => {
    expect(riskTone("low")).toBe("muted");
    expect(riskTone("medium")).toBe("warning");
    expect(riskTone("high")).toBe("destructive");
  });
});

describe("permissionChip", () => {
  it("describes known permissions", () => {
    const chip = permissionChip("mcp:register");
    expect(chip.risk).toBe("medium");
    expect(chip.tone).toBe("warning");
    expect(chip.description).toBe(PERMISSION_DESCRIPTIONS["mcp:register"]);
  });

  it("flags unknown permissions cautiously without dropping them", () => {
    const chip = permissionChip("network:egress");
    expect(chip.permission).toBe("network:egress");
    expect(chip.risk).toBe("medium");
    expect(chip.description).toContain("Not in the SDK permission allowlist");
  });
});

describe("permissionChips", () => {
  it("preserves input order and maps every entry", () => {
    const chips = permissionChips(["fs:project", "ui:panel", "weird:perm"]);
    expect(chips.map((c) => c.permission)).toEqual(["fs:project", "ui:panel", "weird:perm"]);
    expect(chips.map((c) => c.tone)).toEqual(["destructive", "muted", "warning"]);
  });

  it("empty list → no chips", () => {
    expect(permissionChips([])).toEqual([]);
  });
});

describe("trustLevelMeta", () => {
  it("declarative is calm and code is a full-trust warning", () => {
    const declarative = trustLevelMeta("declarative");
    expect(declarative.label).toBe("Declarative");
    expect(declarative.tone).toBe("success");
    expect(declarative.description).toContain("No host code runs");

    const code = trustLevelMeta("code");
    expect(code.label).toBe("Code (Full Trust)");
    expect(code.tone).toBe("destructive");
    expect(code.description).toContain("arbitrary code");
  });
});

describe("requiresApproval / canToggleEnabled", () => {
  it("unapproved code plugins need approval", () => {
    expect(requiresApproval({ trustLevel: "code", approved: false })).toBe(true);
    expect(canToggleEnabled({ trustLevel: "code", approved: false })).toBe(false);
  });

  it("approved code plugins toggle normally", () => {
    expect(requiresApproval({ trustLevel: "code", approved: true })).toBe(false);
    expect(canToggleEnabled({ trustLevel: "code", approved: true })).toBe(true);
  });

  it("declarative plugins never need approval", () => {
    expect(requiresApproval({ trustLevel: "declarative", approved: false })).toBe(false);
    expect(canToggleEnabled({ trustLevel: "declarative", approved: false })).toBe(true);
  });
});