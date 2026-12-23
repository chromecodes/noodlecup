import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";
import { getDesktopBridge } from "../../lib/desktopBridge.js";

/** Frameless-window controls exposed by the Electron preload bridge (see `apps/desktop`). */
export interface DesktopWindowControls {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
}

/**
 * Resolve the preload window controls when running inside Electron (null on
 * the web). Cast through the feature-detected bridge so the console's own
 * mirror type stays untouched.
 */
export function getDesktopWindowControls(): DesktopWindowControls | null {
  const bridge = getDesktopBridge() as unknown as { window?: Partial<DesktopWindowControls> } | null;
  const controls = bridge?.window;
  if (!controls || typeof controls.toggleMaximize !== "function") return null;
  return controls as DesktopWindowControls;
}

/** Toggle maximize/fullscreen of the frameless window; no-op outside Electron. */
export async function toggleDesktopWindowMaximize(): Promise<void> {
  try {
    await getDesktopWindowControls()?.toggleMaximize();
  } catch {
    /* window already gone — frameless chrome is best-effort */
  }
}

/**
 * Dedicated Top Bar slot for a shell column. Each of the four canonical
 * columns (Module Column / Module Nav Column / Module Workspace Column /
 * Module Sub Actions Column) renders its Top Bar through this component so
 * headers share ONE fixed height (`h-10` / 40px) — every independent top bar
 * aligns pixel-for-pixel horizontally across the entire window. In Electron
 * the bar is the frameless drag surface (`.nc-drag-region`, interactive
 * children `.nc-no-drag`); double-clicking the drag area toggles maximize.
 */
export function ColumnHeader({
  label,
  children,
  className,
}: {
  /** Accessible/visible slot label, e.g. "Module Nav Column top bar". */
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot-bar="top"
      aria-label={label}
      onDoubleClick={(event) => {
        // Interactive children (buttons/inputs/tabs) own their double-clicks.
        if ((event.target as HTMLElement).closest("button, a, input, textarea, [role=\"tab\"], [role=\"separator\"]")) {
          return;
        }
        event.preventDefault();
        void toggleDesktopWindowMaximize();
      }}
      className={cn(
        "nc-drag-region flex h-10 shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3",
        className,
      )}
    >
      {children}
    </div>
  );
}
