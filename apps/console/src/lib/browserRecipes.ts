/**
 * Starter browser-recipe presets + pure filtering/interpolation helpers
 * (browser-agent blueprint Phase 4). Zero React, zero DOM: saved recipes come
 * from the API; these are the built-in starting points shown alongside them.
 */

import type { BrowserRecipe } from "@noodlecup/domain";

export interface StarterBrowserRecipe {
  /** Stable slug id (never collides with server-generated UUIDs). */
  id: string;
  name: string;
  description: string;
  /** Prompt template; `{{var}}` placeholders are filled by the runner. */
  prompt: string;
}

/** Built-in recipes every user starts with (shown before saved DB recipes). */
export const DEFAULT_BROWSER_RECIPES: readonly StarterBrowserRecipe[] = Object.freeze([
  {
    id: "starter-research-topic",
    name: "Research topic with sources",
    description: "Open the browser, research a topic across reputable sources, and collect citations.",
    prompt:
      "Use the live browser to research {{topic}}. Visit at least 3 reputable sources, take notes with URLs, and finish with a short summary plus a numbered source list.",
  },
  {
    id: "starter-extract-table",
    name: "Extract page table to CSV",
    description: "Pull the main data table off a page and save it as a CSV file.",
    prompt:
      "Open {{url}} in the browser, find the main data table, extract it, and save it as a CSV file in the project. Report the row count and the CSV path.",
  },
  {
    id: "starter-staging-check",
    name: "Check console & layout of staging URL",
    description: "Load a staging URL, watch the console for errors, and sanity-check the layout.",
    prompt:
      "Open {{url}} in the browser. Check the console for errors and warnings, verify the layout renders without overflow or broken images, and report findings with screenshots.",
  },
  {
    id: "starter-summarize-page",
    name: "Summarize page as Markdown",
    description: "Read a page end-to-end and produce a structured Markdown summary.",
    prompt:
      "Open {{url}} in the browser, read the full page, and write a structured Markdown summary (headings, key facts, open questions) to a file in the project.",
  },
]);

/** Anything the recipes panel can list: starters and saved DB recipes. */
export interface RecipeListItem {
  id: string;
  name: string;
  description: string | null;
  prompt: string;
  isStarter: boolean;
}

/** Starters first, then saved recipes (server order preserved). */
export function toRecipeListItems(saved: readonly BrowserRecipe[]): RecipeListItem[] {
  return [
    ...DEFAULT_BROWSER_RECIPES.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      prompt: r.prompt,
      isStarter: true as const,
    })),
    ...saved.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      prompt: r.prompt,
      isStarter: false as const,
    })),
  ];
}

/** Case-insensitive filter over name/description/prompt; empty query = all. */
export function filterRecipes<T extends { name: string; description?: string | null; prompt: string }>(
  recipes: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...recipes];
  return recipes.filter((r) => {
    const haystack = `${r.name}\n${r.description ?? ""}\n${r.prompt}`.toLowerCase();
    return haystack.includes(q);
  });
}

/** Replace `{{var}}` placeholders with `vars` values; unknown vars stay put. */
export function interpolatePrompt(prompt: string, vars: Readonly<Record<string, string>>): string {
  return prompt.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key]! : whole,
  );
}

/** `{{placeholder}}` keys present in a prompt template. */
export function promptPlaceholders(prompt: string): string[] {
  const keys = new Set<string>();
  for (const match of prompt.matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)) {
    if (match[1]) keys.add(match[1]);
  }
  return [...keys];
}
