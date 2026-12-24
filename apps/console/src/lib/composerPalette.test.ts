import { describe, expect, it } from "vitest";
import {
  applyComposerTrigger,
  buildMentionItems,
  buildSlashItems,
  BUILTIN_COMPOSER_COMMANDS,
  filterComposerItems,
  parseComposerTrigger,
} from "./composerPalette.js";

describe("parseComposerTrigger", () => {
  it("detects an @ token at the caret", () => {
    const t = parseComposerTrigger("look at @file.ts", "look at @file".length);
    expect(t).toEqual({ kind: "@", query: "file", start: 8, end: 13 });
  });

  it("detects a / token at the caret", () => {
    const t = parseComposerTrigger("/comp", 5);
    expect(t).toEqual({ kind: "/", query: "comp", start: 0, end: 5 });
  });

  it("returns null when the caret is not on a trigger token", () => {
    expect(parseComposerTrigger("plain text", 4)).toBeNull();
    expect(parseComposerTrigger("", 0)).toBeNull();
  });

  it("ignores email addresses (mid-word @)", () => {
    expect(parseComposerTrigger("mail me at bob@x.com", "mail me at bob@x.com".length)).toBeNull();
  });

  it("ignores mid-word slashes", () => {
    expect(parseComposerTrigger("and/or", "and/or".length)).toBeNull();
    expect(parseComposerTrigger("src/index.ts", "src/index.ts".length)).toBeNull();
  });

  it("allows a trigger right after whitespace or at start", () => {
    expect(parseComposerTrigger("do @thing", 6)?.kind).toBe("@");
    expect(parseComposerTrigger("/reset", 2)?.start).toBe(0);
    expect(parseComposerTrigger("/reset", 0)).toBeNull(); // caret before the token
  });

  it("clamps the caret to the text bounds", () => {
    expect(parseComposerTrigger("@ab", 99)).toEqual({ kind: "@", query: "ab", start: 0, end: 3 });
    expect(parseComposerTrigger("@ab", -5)).toBeNull(); // caret before the token → no active token
  });

  it("supports path-ish characters in the query", () => {
    const t = parseComposerTrigger("@src/comp/on", "@src/comp/on".length);
    expect(t?.query).toBe("src/comp/on");
  });
});

describe("applyComposerTrigger", () => {
  it("replaces the token and preserves surrounding text verbatim", () => {
    const text = "see @fi and more";
    const t = parseComposerTrigger(text, 7)!;
    // The space after the token is part of the preserved remainder.
    expect(applyComposerTrigger(text, t, "@file.ts ")).toBe("see @file.ts  and more");
  });

  it("can delete the token with an empty replacement", () => {
    const text = "run /clea now";
    const t = parseComposerTrigger(text, 9)!;
    expect(t?.query).toBe("clea");
    expect(applyComposerTrigger(text, t, "")).toBe("run  now");
  });
});

describe("buildSlashItems", () => {
  it("lists builtin commands then merged skills", () => {
    const items = buildSlashItems([
      { id: "tdd", name: "TDD", description: "red green refactor" },
    ]);
    expect(items.slice(0, BUILTIN_COMPOSER_COMMANDS.length).map((i) => i.label)).toEqual(
      BUILTIN_COMPOSER_COMMANDS.map((c) => c.label),
    );
    const skill = items.find((i) => i.id === "skill:tdd");
    expect(skill?.kind).toBe("skill");
    expect(skill?.insert).toBe("/skill tdd ");
    expect(skill?.hint).toBe("red green refactor");
  });

  it("gives every builtin command a runnable action", () => {
    const items = buildSlashItems([]);
    for (const cmd of BUILTIN_COMPOSER_COMMANDS) {
      expect(items.find((i) => i.id === `cmd:${cmd.id}`)?.action).toBe(cmd.id);
    }
  });
});

describe("buildMentionItems", () => {
  it("emits threads first, then files, with sensible insert text", () => {
    const items = buildMentionItems(
      [{ id: "t1", title: "Auth bug" }],
      [{ path: "src/a.ts", name: "a.ts" }, { path: "src/dir", name: "dir", isDirectory: true }],
    );
    expect(items.map((i) => i.kind)).toEqual(["thread", "file", "file"]);
    expect(items[0]!.insert).toBe("@Auth bug ");
    expect(items[1]!.insert).toBe("@src/a.ts ");
    expect(items[2]!.hint).toBe("src/dir/");
  });
});

describe("filterComposerItems", () => {
  const items = buildMentionItems([{ id: "t1", title: "Auth bug" }], [{ path: "src/auth.ts", name: "auth.ts" }]);

  it("returns everything for an empty query", () => {
    expect(filterComposerItems(items, "   ")).toHaveLength(items.length);
  });

  it("filters case-insensitively on label and hint", () => {
    expect(filterComposerItems(items, "AUTH").map((i) => i.id)).toEqual(["thread:t1", "file:src/auth.ts"]);
    expect(filterComposerItems(items, "zzz")).toHaveLength(0);
  });
});
