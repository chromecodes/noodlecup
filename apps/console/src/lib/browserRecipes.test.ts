import { describe, expect, it } from "vitest";
import type { BrowserRecipe } from "@noodlecup/domain";
import {
  DEFAULT_BROWSER_RECIPES,
  filterRecipes,
  interpolatePrompt,
  promptPlaceholders,
  toRecipeListItems,
} from "./browserRecipes.js";

function savedRecipe(overrides: Partial<BrowserRecipe> = {}): BrowserRecipe {
  return {
    id: "uuid-1",
    actorId: "local",
    projectId: null,
    name: "My recipe",
    description: null,
    prompt: "Do the thing on {{url}}",
    stepsJson: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("DEFAULT_BROWSER_RECIPES", () => {
  it("ships the documented starter presets with unique slug ids", () => {
    const names = DEFAULT_BROWSER_RECIPES.map((r) => r.name);
    expect(names).toContain("Research topic with sources");
    expect(names).toContain("Extract page table to CSV");
    expect(names).toContain("Check console & layout of staging URL");
    const ids = DEFAULT_BROWSER_RECIPES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of DEFAULT_BROWSER_RECIPES) {
      expect(r.id).toMatch(/^starter-/);
      expect(r.name.length).toBeGreaterThan(0);
      expect(r.description.length).toBeGreaterThan(0);
      expect(r.prompt.length).toBeGreaterThan(0);
    }
  });

  it("is frozen against accidental mutation", () => {
    expect(Object.isFrozen(DEFAULT_BROWSER_RECIPES)).toBe(true);
  });
});

describe("toRecipeListItems", () => {
  it("lists starters first, then saved recipes, flagging origin", () => {
    const items = toRecipeListItems([savedRecipe(), savedRecipe({ id: "uuid-2", name: "Second" })]);
    expect(items).toHaveLength(DEFAULT_BROWSER_RECIPES.length + 2);
    expect(items[0]!.isStarter).toBe(true);
    expect(items.at(-2)).toMatchObject({ id: "uuid-1", name: "My recipe", isStarter: false });
    expect(items.at(-1)).toMatchObject({ id: "uuid-2", isStarter: false });
  });

  it("handles an empty saved list", () => {
    expect(toRecipeListItems([])).toHaveLength(DEFAULT_BROWSER_RECIPES.length);
  });
});

describe("filterRecipes", () => {
  const recipes = [
    { name: "Research topic", description: "find sources", prompt: "research {{topic}}" },
    { name: "Table extract", description: null, prompt: "extract the CSV" },
  ];

  it("matches case-insensitively across name/description/prompt", () => {
    expect(filterRecipes(recipes, "RESEARCH")).toHaveLength(1);
    expect(filterRecipes(recipes, "sources")).toHaveLength(1);
    expect(filterRecipes(recipes, "csv")).toHaveLength(1);
    expect(filterRecipes(recipes, "extract")).toHaveLength(1);
  });

  it("returns everything for empty/whitespace queries and nothing for no-match", () => {
    expect(filterRecipes(recipes, "")).toHaveLength(2);
    expect(filterRecipes(recipes, "   ")).toHaveLength(2);
    expect(filterRecipes(recipes, "zzzz")).toHaveLength(0);
  });
});

describe("interpolatePrompt / promptPlaceholders", () => {
  it("fills {{var}} placeholders (whitespace tolerant)", () => {
    expect(interpolatePrompt("Open {{url}} and search {{ topic }}.", { url: "https://x.dev", topic: "cats" })).toBe(
      "Open https://x.dev and search cats.",
    );
  });

  it("leaves unknown placeholders untouched", () => {
    expect(interpolatePrompt("Hello {{name}}", {})).toBe("Hello {{name}}");
  });

  it("collects placeholder keys", () => {
    expect(promptPlaceholders("{{url}} {{ topic }} {{url}}")).toEqual(["url", "topic"]);
    expect(promptPlaceholders("no placeholders")).toEqual([]);
  });

  it("every starter prompt only uses known placeholders", () => {
    for (const r of DEFAULT_BROWSER_RECIPES) {
      for (const key of promptPlaceholders(r.prompt)) {
        expect(["topic", "url"]).toContain(key);
      }
    }
  });
});
