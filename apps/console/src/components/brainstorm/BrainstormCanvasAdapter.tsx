import { lazy, Suspense, useMemo, useRef } from "react";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import { cn } from "../../lib/cn.js";

/**
 * Lazy-loaded `@excalidraw/excalidraw` (MIT) — the whole package (CSS +
 * fonts) stays out of the main console bundle until a Brainstorm canvas is
 * actually opened (blueprint §2.5). Excalidraw's chrome follows the shell's
 * light/dark polarity via the `theme` prop.
 */
const Excalidraw = lazy(async () => {
  // Two parallel dynamic imports: the CSS chunk rides along with the JS.
  const [mod] = await Promise.all([
    import("@excalidraw/excalidraw"),
    import("@excalidraw/excalidraw/index.css"),
  ]);
  return { default: mod.Excalidraw };
});

/** Parse a stored scene JSON string defensively; garbage → blank scene. */
function parseScene(sceneJson: string): ImportedDataState {
  try {
    const parsed = JSON.parse(sceneJson) as {
      elements?: unknown;
      appState?: unknown;
      files?: unknown;
    };
    return {
      ...(Array.isArray(parsed.elements) ? { elements: parsed.elements as readonly ExcalidrawElement[] } : {}),
      ...(parsed.appState && typeof parsed.appState === "object" ? { appState: parsed.appState as ImportedDataState["appState"] } : {}),
      ...(parsed.files && typeof parsed.files === "object" ? { files: parsed.files as ImportedDataState["files"] } : {}),
    };
  } catch {
    return {};
  }
}

export interface BrainstormCanvasAdapterProps {
  /** Remount key source (e.g. `boardId:version`) — external reloads swap the scene. */
  sceneKey: string;
  sceneJson: string;
  /** Excalidraw chrome polarity derived from the shell theme (`isLightThemeMode`). */
  theme: "light" | "dark";
  readOnly?: boolean;
  /** Raw strokes in, serialized Excalidraw JSON out (debounced upstream). */
  onChange?: (sceneJson: string) => void;
  className?: string;
}

/**
 * Thin wrapper around the lazy Excalidraw canvas: parse-on-mount, serialize
 * via the official `serializeAsJSON` (so stored scenes always round-trip),
 * and skip change events fired by the initial restore pass (`appState.isLoading`).
 */
export function BrainstormCanvasAdapter({
  sceneKey,
  sceneJson,
  theme,
  readOnly = false,
  onChange,
  className,
}: BrainstormCanvasAdapterProps) {
  const initialData = useMemo<ImportedDataState>(
    () => parseScene(sceneJson),
    // sceneJson is intentionally NOT a dep: the canvas is the single source
    // of truth while mounted — external updates remount via `sceneKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sceneKey],
  );

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const handleSceneChange = (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    // The restore pass (and socket refills) fire onChange with isLoading=true;
    // persist only settled human edits.
    if (appState.isLoading) return;
    // Dynamic import keeps `serializeAsJSON` (and the whole Excalidraw
    // bundle) inside the lazy chunk — a static import here would pull the
    // package into the main console bundle and defeat the adapter entirely.
    // By the time the user draws, the canvas module is already loaded.
    void import("@excalidraw/excalidraw").then((mod) => {
      onChangeRef.current?.(mod.serializeAsJSON(elements, appState, files, "local"));
    });
  };

  return (
    <div className={cn("relative h-full min-h-0 w-full overflow-hidden", className)} key={sceneKey}>
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center text-xs text-[var(--muted-foreground)]">
            Loading canvas…
          </div>
        }
      >
        <Excalidraw
          theme={theme}
          initialData={initialData}
          viewModeEnabled={readOnly}
          gridModeEnabled={false}
          UIOptions={{
            canvasActions: {
              loadScene: false,
              saveToActiveFile: false,
              export: false,
              saveAsImage: false,
              clearCanvas: false,
            },
          }}
          onChange={handleSceneChange}
        />
      </Suspense>
    </div>
  );
}
