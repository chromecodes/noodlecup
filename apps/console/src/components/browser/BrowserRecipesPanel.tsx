import { useCallback, useEffect, useMemo, useState } from "react";
import { ChefHat, Pencil, Play, Plus, Search, Trash2, X } from "lucide-react";
import type { BrowserRecipe } from "@noodlecup/domain";
import { api } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { DEFAULT_BROWSER_RECIPES, filterRecipes, toRecipeListItems, type RecipeListItem } from "../../lib/browserRecipes.js";
import { Button } from "../ui/button.js";
import { Input, Textarea } from "../ui/input.js";

export interface BrowserRecipesPanelProps {
  /** Project scope for saved recipes (`null` = global only). */
  projectId: string | null;
  /** "Run in chat": inserts the recipe prompt into the active composer. */
  onRunPrompt: (prompt: string) => void;
  onError: (message: string) => void;
}

interface RecipeFormState {
  id: string | null; // null = creating, otherwise editing this saved recipe
  name: string;
  description: string;
  prompt: string;
}

const emptyForm = (): RecipeFormState => ({ id: null, name: "", description: "", prompt: "" });

/**
 * Saved + starter browser recipes (browser-agent Phase 4): lists the built-in
 * starters alongside per-project DB recipes, supports create/edit/delete, and
 * "Run in chat" pushes the prompt into the active thread composer.
 */
export function BrowserRecipesPanel({ projectId, onRunPrompt, onError }: BrowserRecipesPanelProps) {
  const [saved, setSaved] = useState<BrowserRecipe[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<RecipeFormState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const recipes = await api.browserRecipes(projectId);
      setSaved(Array.isArray(recipes) ? recipes : []);
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
      setSaved([]);
    } finally {
      setLoading(false);
    }
  }, [projectId, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = useMemo<RecipeListItem[]>(() => toRecipeListItems(saved), [saved]);
  const visible = useMemo(() => filterRecipes(items, query), [items, query]);

  const submitForm = async () => {
    if (!form) return;
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    if (name.length === 0 || prompt.length === 0) {
      onError("Recipe name and prompt are required.");
      return;
    }
    setBusy(true);
    try {
      if (form.id === null) {
        await api.createBrowserRecipe({
          ...(projectId ? { projectId } : {}),
          name,
          prompt,
          ...(form.description.trim().length > 0 ? { description: form.description.trim() } : {}),
        });
      } else {
        await api.patchBrowserRecipe(form.id, {
          name,
          prompt,
          description: form.description.trim().length > 0 ? form.description.trim() : null,
        });
      }
      setForm(null);
      await load();
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const removeRecipe = async (id: string) => {
    setBusy(true);
    try {
      await api.deleteBrowserRecipe(id);
      if (form?.id === id) setForm(null);
      await load();
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (item: RecipeListItem) => {
    setForm({ id: item.id, name: item.name, description: item.description ?? "", prompt: item.prompt });
  };

  const duplicateStarter = (item: RecipeListItem) => {
    setForm({ id: null, name: item.name, description: item.description ?? "", prompt: item.prompt });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2.5">
      <div className="flex items-center gap-1.5">
        <ChefHat className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        <span className="text-[12px] font-medium text-[var(--foreground)]">Browser recipes</span>
        <span className="text-[10px] text-[var(--subtle-foreground)]">
          {DEFAULT_BROWSER_RECIPES.length} starter · {saved.length} saved
        </span>
        <span className="flex-1" />
        <Button
          variant={form === null ? "default" : "ghost"}
          size="xs"
          onClick={() => setForm(form === null ? emptyForm() : null)}
          aria-label={form === null ? "New recipe" : "Close recipe form"}
        >
          {form === null ? <Plus className="h-3 w-3" /> : <X className="h-3 w-3" />}
          <span>{form === null ? "New recipe" : "Close"}</span>
        </Button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--subtle-foreground)]" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter recipes…"
          aria-label="Filter recipes"
          className="h-6 w-full pl-7 text-[11px]"
        />
      </div>

      {form !== null ? (
        <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--background)] p-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
            {form.id === null ? "New recipe" : "Edit recipe"}
          </span>
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Recipe name"
            aria-label="Recipe name"
            className="h-6 text-[11px]"
          />
          <Input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Short description (optional)"
            aria-label="Recipe description"
            className="h-6 text-[11px]"
          />
          <Textarea
            value={form.prompt}
            onChange={(e) => setForm({ ...form, prompt: e.target.value })}
            placeholder="Prompt — use {{url}} / {{topic}} placeholders"
            aria-label="Recipe prompt"
            rows={3}
            className="px-2 py-1 font-mono text-[10px]"
          />
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="xs" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button variant="default" size="xs" disabled={busy} onClick={() => void submitForm()}>
              {busy ? "Saving…" : form.id === null ? "Create recipe" : "Save changes"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <p className="px-1 py-2 text-[11px] text-[var(--muted-foreground)]">Loading recipes…</p>
        ) : visible.length === 0 ? (
          <p className="px-1 py-2 text-[11px] text-[var(--muted-foreground)]">
            {query.length > 0 ? "No recipes match the filter." : "No recipes yet — create one above."}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {visible.map((item) => (
              <li
                key={item.id}
                className="group rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--background)] px-2 py-1.5 transition hover:bg-[var(--state-hover)]"
              >
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--foreground)]" title={item.name}>
                    {item.name}
                  </span>
                  {item.isStarter ? (
                    <span className="shrink-0 rounded-full border border-[var(--border-hairline)] px-1.5 py-px text-[9px] uppercase tracking-wider text-[var(--subtle-foreground)]">
                      Starter
                    </span>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => onRunPrompt(item.prompt)}
                    aria-label={`Run recipe ${item.name}`}
                    title="Insert this prompt into the chat composer"
                  >
                    <Play className="h-3 w-3" />
                    <span>Run</span>
                  </Button>
                  {item.isStarter ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => duplicateStarter(item)}
                      aria-label={`Duplicate recipe ${item.name}`}
                      title="Save a copy as my own recipe"
                    >
                      <Plus className="h-3 w-3" />
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => startEdit(item)}
                        aria-label={`Edit recipe ${item.name}`}
                        title="Edit recipe"
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => void removeRecipe(item.id)}
                        aria-label={`Delete recipe ${item.name}`}
                        title="Delete recipe"
                        className={cn("hover:text-[var(--destructive-text)]")}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </>
                  )}
                </div>
                {item.description ? (
                  <p className="mt-0.5 line-clamp-2 text-[10px] leading-relaxed text-[var(--muted-foreground)]">{item.description}</p>
                ) : null}
                <p className="mt-0.5 line-clamp-2 font-mono text-[9.5px] leading-relaxed text-[var(--subtle-foreground)]">
                  {item.prompt}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
