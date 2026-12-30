import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS_SECTION,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  filterSettingsSections,
  groupedSettingsSections,
} from "./sections.js";

describe("settings section registry", () => {
  it("covers exactly the 18 documented sections", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toHaveLength(18);
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.id)).size).toBe(18);
  });

  it("registers the Mobile Connect section under system", () => {
    const mobile = SETTINGS_SECTIONS.find((s) => s.id === "mobile");
    expect(mobile).toMatchObject({ group: "system" });
  });

  it("registers the Integrations section under agents", () => {
    const integrations = SETTINGS_SECTIONS.find((s) => s.id === "integrations");
    expect(integrations).toMatchObject({ group: "agents" });
  });

  it("registers the Time & Date section under preferences", () => {
    const time = SETTINGS_SECTIONS.find((s) => s.id === "time");
    expect(time).toMatchObject({ group: "preferences" });
  });

  it("assigns every section to a valid, non-empty group with zero orphans", () => {
    const validGroups = new Set(SETTINGS_GROUPS.map((g) => g.id));
    for (const section of SETTINGS_SECTIONS) {
      expect(validGroups.has(section.group), `${section.id} has group "${section.group}"`).toBe(true);
    }
    const grouped = groupedSettingsSections();
    const groupedIds = grouped.flatMap((g) => g.sections.map((s) => s.id));
    expect(groupedIds.sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.id).sort());
    // Zero duplicates: every section appears in exactly one group bucket.
    expect(new Set(groupedIds).size).toBe(groupedIds.length);
  });

  it("renders groups in registry order and only non-empty ones", () => {
    const grouped = groupedSettingsSections();
    const expectedOrder = SETTINGS_GROUPS.filter((g) =>
      SETTINGS_SECTIONS.some((s) => s.group === g.id),
    ).map((g) => g.id);
    expect(grouped.map((g) => g.group.id)).toEqual(expectedOrder);
  });

  it("defaults to the General section", () => {
    expect(DEFAULT_SETTINGS_SECTION).toBe("general");
    expect(SETTINGS_SECTIONS.find((s) => s.id === DEFAULT_SETTINGS_SECTION)?.group).toBe("workspace");
  });

  it("filterSettingsSections matches labels and descriptions case-insensitively", () => {
    expect(filterSettingsSections(SETTINGS_SECTIONS, "").length).toBe(SETTINGS_SECTIONS.length);
    expect(filterSettingsSections(SETTINGS_SECTIONS, "  ").length).toBe(SETTINGS_SECTIONS.length);
    expect(filterSettingsSections(SETTINGS_SECTIONS, "appearance").map((s) => s.id)).toEqual(["appearance"]);
    expect(filterSettingsSections(SETTINGS_SECTIONS, "SSH").map((s) => s.id)).toEqual(["connections"]);
    expect(filterSettingsSections(SETTINGS_SECTIONS, "zzz-no-match")).toEqual([]);
  });
});
