import { describe, expect, it } from "vitest";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import {
  THREAD_SETTINGS_STORAGE_KEY,
  buildLiveModelOptions,
  clampInactiveDays,
  clampSnoozeHours,
  computeClonePreviewPath,
  defaultThreadSettings,
  formatSnoozeMenuSummary,
  nextSnoozeRuleId,
  normalizeThreadSettings,
  normalizeTimeHHMM,
  parseModelPreference,
  readThreadSettings,
  resolveSnoozeOptions,
  shouldAcceptNextPromptOnTab,
  writeThreadSettings,
  type SnoozeRule,
} from "./threadSettings.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    raw: () => map.get(THREAD_SETTINGS_STORAGE_KEY),
  };
}

describe("threadSettings defaults and storage", () => {
  it("returns expected defaults when storage is empty or corrupt", () => {
    const empty = readThreadSettings(memoryStorage());
    expect(empty.projectStartDir).toBe("");
    expect(empty.cloneIntoHostFolders).toBe(false);
    expect(empty.defaultPermissionMode).toBe("prompt");
    expect(empty.defaultWorkspaceMode).toBe("shared");
    expect(empty.autoSettleMerged).toBe(true);
    expect(empty.autoSettleInactive).toBe(false);
    expect(empty.autoSettleInactiveDays).toBe(7);
    expect(empty.keepThreadsWithPr).toBe(true);
    expect(empty.suggestNextPrompt).toBe(false);
    expect(empty.snoozeOptions.length).toBe(3);

    const corrupt = readThreadSettings(memoryStorage({ [THREAD_SETTINGS_STORAGE_KEY]: "{not-json" }));
    expect(corrupt).toEqual(defaultThreadSettings());
  });

  it("clamps invalid numbers and rejects unknown enum values", () => {
    const normalized = normalizeThreadSettings({
      projectStartDir: "  ~/code  ",
      defaultPermissionMode: "super-admin",
      defaultWorkspaceMode: "cloud-pod",
      autoSettleInactiveDays: 0,
      snoozeOptions: [
        { id: "a", kind: "after_hours", hours: 999, time: "25:99", weekday: 9 },
        { id: "b", kind: "bogus", hours: -5, time: "8:05", weekday: -1 },
      ],
    });
    expect(normalized.projectStartDir).toBe("~/code");
    expect(normalized.defaultPermissionMode).toBe("prompt");
    expect(normalized.defaultWorkspaceMode).toBe("shared");
    expect(normalized.autoSettleInactiveDays).toBe(1);
    expect(normalized.snoozeOptions[0]).toEqual({
      id: "a",
      kind: "after_hours",
      hours: 168,
      time: "09:00",
      weekday: 2,
    });
    expect(normalized.snoozeOptions[1]).toEqual({
      id: "b",
      kind: "after_hours",
      hours: 1,
      time: "08:05",
      weekday: 6,
    });
  });

  it("round-trips through writeThreadSettings / readThreadSettings", () => {
    const store = memoryStorage();
    const next = {
      ...defaultThreadSettings(),
      projectStartDir: "/srv/repos",
      cloneIntoHostFolders: true,
      defaultPermissionMode: "auto" as const,
      defaultWorkspaceMode: "worktree" as const,
      autoSettleInactive: true,
      autoSettleInactiveDays: 14,
    };
    writeThreadSettings(next, store);
    expect(readThreadSettings(store)).toEqual(next);
  });

  it("validates clamp helpers and time normalization", () => {
    expect(clampInactiveDays(0)).toBe(1);
    expect(clampInactiveDays(999)).toBe(365);
    expect(clampInactiveDays("abc")).toBe(7);
    expect(clampSnoozeHours(0)).toBe(1);
    expect(clampSnoozeHours(500)).toBe(168);
    expect(normalizeTimeHHMM("9:05")).toBe("09:05");
    expect(normalizeTimeHHMM("99:00", "08:00")).toBe("08:00");
  });
});

describe("resolveSnoozeOptions", () => {
  const fixedNow = new Date(2026, 11, 27, 21, 18, 0, 0); // Sun Dec 27, 2026 21:18 local

  it("sorts soonest-first and builds the Menu now summary", () => {
    const rules: SnoozeRule[] = [
      { id: "r3", kind: "tomorrow_at", hours: 1, time: "09:00", weekday: 1 },
      { id: "r2", kind: "after_hours", hours: 3, time: "09:00", weekday: 1 },
      { id: "r1", kind: "after_hours", hours: 1, time: "09:00", weekday: 1 },
    ];
    const resolved = resolveSnoozeOptions(rules, fixedNow);
    expect(resolved.map((r) => r.label)).toEqual(["In 1 hour", "In 3 hours", "Tomorrow"]);
    expect(resolved[0]?.timeHint).toBe("22:18");
    expect(resolved[1]?.timeHint).toBe("00:18");
    expect(resolved.every((r) => r.warning === null)).toBe(true);
    expect(formatSnoozeMenuSummary(resolved)).toBe("Menu now: In 1 hour · In 3 hours · Tomorrow · Indefinitely");
  });

  it("flags duplicate resolved timestamps and passed-today entries", () => {
    const rules: SnoozeRule[] = [
      { id: "r1", kind: "after_hours", hours: 1, time: "09:00", weekday: 1 },
      { id: "r2", kind: "today_at", hours: 1, time: "22:18", weekday: 1 },
      { id: "r3", kind: "today_at", hours: 1, time: "08:00", weekday: 1 },
    ];
    const resolved = resolveSnoozeOptions(rules, fixedNow);
    expect(resolved[0]?.warning).toBeNull();
    expect(resolved[1]?.warning).toBe("Same time as an option above");
    expect(resolved[2]?.warning).toBe("Passed for today");
    expect(resolved[2]?.triggerAt).toBeNull();
    expect(formatSnoozeMenuSummary(resolved)).toBe("Menu now: In 1 hour · Indefinitely");
  });

  it("computes next weekday occurrence and unique rule ids", () => {
    const rules: SnoozeRule[] = [
      { id: "snooze-1", kind: "weekday_at", hours: 1, time: "09:00", weekday: 1 }, // Mon
    ];
    const resolved = resolveSnoozeOptions(rules, fixedNow);
    expect(resolved[0]?.label).toBe("Mon 09:00");
    expect(resolved[0]?.triggerAt).not.toBeNull();
    expect(nextSnoozeRuleId(rules)).toBe("snooze-2");
  });
});

describe("live model option helpers", () => {
  it("builds deduplicated options from discoveries and profile defaultModel", () => {
    const profiles: ProfileRecord[] = [
      {
        id: "prof-1",
        actorId: "local",
        harnessId: "pi",
        name: "Pi Main",
        authMethod: "api_key",
        credentialDir: "/tmp/p1",
        defaultModel: "claude-sonnet",
        status: "ready",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const discoveries: Record<string, ProfileDiscovery> = {
      "prof-1": {
        authenticated: true,
        models: [
          { id: "claude-sonnet", label: "Claude Sonnet" },
          { id: "gpt-test", label: "GPT Test" },
        ],
        quota: null,
      },
    };
    const options = buildLiveModelOptions(profiles, discoveries);
    expect(options).toHaveLength(2);
    expect(options[0]?.value).toBe("prof-1::claude-sonnet");
    expect(parseModelPreference(options[1]!.value)).toEqual({ profileId: "prof-1", modelId: "gpt-test" });
    expect(parseModelPreference("")).toBeNull();
  });

  it("computes safe clone preview paths and Tab suggestion acceptance", () => {
    expect(computeClonePreviewPath("https://github.com/acme/demo.git", "/tmp/work", true)).toBe(
      "/tmp/work/github.com/acme/demo",
    );
    expect(computeClonePreviewPath("git@github.com:acme/demo.git", "/tmp/work/", false)).toBe(
      "/tmp/work/demo",
    );
    expect(computeClonePreviewPath("file:///etc/passwd", "/tmp/work", true)).toBeNull();
    expect(computeClonePreviewPath("https://github.com/../etc/passwd", "/tmp/work", true)).toBeNull();

    expect(
      shouldAcceptNextPromptOnTab({ key: "Tab", value: "", suggestion: "Run the tests", paletteOpen: false }),
    ).toBe(true);
    expect(
      shouldAcceptNextPromptOnTab({ key: "Tab", value: "typing", suggestion: "Run the tests", paletteOpen: false }),
    ).toBe(false);
    expect(
      shouldAcceptNextPromptOnTab({ key: "Tab", value: "", suggestion: "Run the tests", paletteOpen: true }),
    ).toBe(false);
    expect(
      shouldAcceptNextPromptOnTab({ key: "Enter", value: "", suggestion: "Run the tests", paletteOpen: false }),
    ).toBe(false);
  });
});
