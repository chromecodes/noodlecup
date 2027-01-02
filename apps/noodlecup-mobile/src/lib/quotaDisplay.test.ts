import { describe, expect, it } from "vitest";
import type { QuotaAccountEntry } from "@noodlecup/mobile-core";
import { weeklyRemainingSegments } from "./quotaDisplay.js";

function entry(overrides: Partial<QuotaAccountEntry> & Pick<QuotaAccountEntry, "profileName" | "windowId">): QuotaAccountEntry {
  return {
    profileId: "p1",
    harnessId: "codex",
    status: "connected",
    accountLabel: null,
    planLabel: null,
    windowKind: "weekly",
    window: "weekly",
    group: null,
    windowLabel: null,
    usedPct: 0,
    leftPct: 100,
    resetsAt: null,
    resetMs: null,
    countdown: null,
    resetPassed: false,
    summary: null,
    ...overrides,
  };
}

describe("weeklyRemainingSegments", () => {
  it("maps remaining % (never used) with honest tones", () => {
    const segments = weeklyRemainingSegments([
      entry({ profileName: "Work", windowId: "w1", windowLabel: "Weekly", leftPct: 72 }),
      entry({ profileName: "Alt", windowId: "w2", leftPct: 5 }),
    ]);
    expect(segments).toEqual([
      { label: "Work · Weekly", leftPct: 72, toneVar: "var(--chart-primary)" },
      { label: "Alt · w2", leftPct: 5, toneVar: "var(--chart-destructive)" },
    ]);
  });

  it("falls back to windowId when no label exists and maps warning tone", () => {
    const segments = weeklyRemainingSegments([entry({ profileName: "Pro", windowId: "weekly", leftPct: 25 })]);
    expect(segments[0]?.label).toBe("Pro · weekly");
    expect(segments[0]?.toneVar).toBe("var(--chart-warning)");
  });

  it("returns empty for no weekly entries", () => {
    expect(weeklyRemainingSegments([])).toEqual([]);
  });
});
