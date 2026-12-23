import type { ModuleContext } from "../../modules/types.js";
import { getModule } from "../../modules/registry.js";

/**
 * Renders any Activity Rail module inside the docked panel through the exact
 * same `getModule(id).render(ctx)` seam the shell uses — zero duplication.
 * A module removed from the registry degrades to an honest empty state.
 */
export function ModuleTab({ moduleId, moduleContext }: { moduleId: string; moduleContext: ModuleContext }) {
  const mod = getModule(moduleId);
  if (!mod) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        Module “{moduleId}” is no longer registered.
      </div>
    );
  }
  const body = mod.renderWorkspace?.(moduleContext) ?? mod.render(moduleContext);
  const wrapped = mod.wrapSlots ? mod.wrapSlots(body, moduleContext) : body;
  return <div className="flex h-full min-h-0 flex-col overflow-hidden">{wrapped}</div>;
}
