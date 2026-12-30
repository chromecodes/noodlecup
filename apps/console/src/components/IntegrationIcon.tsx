import { Blocks } from "lucide-react";
import { cn } from "../lib/cn.js";

/**
 * Local bundled full-color official brand logos for App Connect MCP presets.
 * Zero runtime external fetches — Vite inlines/bundles every SVG directly from
 * `src/assets/logos/integrations/<presetId>.svg`.
 *
 * Adding a new SVG matching a preset's `id` registers it automatically.
 */
const ICON_MODULES = import.meta.glob<string>("../assets/logos/integrations/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

const ICON_BY_ID: Record<string, string> = Object.fromEntries(
  Object.entries(ICON_MODULES).map(([path, url]) => {
    const file = path.split("/").pop() ?? "";
    return [file.replace(/\.svg$/i, "").toLowerCase(), url];
  }),
);

/** Monochrome dark-ink brand marks that need contrast inversion on dark surfaces. */
const DARK_INK_ICON_IDS = new Set(["github", "linear", "sentry", "vercel"]);

export interface IntegrationIconProps {
  id: string;
  name?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<IntegrationIconProps["size"]>, string> = {
  sm: "h-4 w-4",
  md: "h-5 w-5",
  lg: "h-7 w-7",
};

const WRAP_CLASSES: Record<NonNullable<IntegrationIconProps["size"]>, string> = {
  sm: "h-6 w-6",
  md: "h-8 w-8",
  lg: "h-10 w-10",
};

/** Resolve the bundled SVG URL for a preset id (exported for unit tests). */
export function resolveIntegrationIconUrl(id: string): string | null {
  const key = id.trim().toLowerCase();
  return ICON_BY_ID[key] ?? null;
}

/** Shared official brand logo chip for external MCP integrations. */
export function IntegrationIcon({ id, name, size = "md", className }: IntegrationIconProps) {
  const key = id.trim().toLowerCase();
  const src = ICON_BY_ID[key];
  const needsDarkInvert = DARK_INK_ICON_IDS.has(key);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]",
        WRAP_CLASSES[size],
        className,
      )}
      aria-hidden="true"
    >
      {src ? (
        <img
          src={src}
          alt={name ? `${name} logo` : ""}
          loading="lazy"
          decoding="async"
          className={cn("object-contain", SIZE_CLASSES[size], needsDarkInvert && "dark:invert")}
        />
      ) : (
        <Blocks className={cn("text-[var(--muted-foreground)]", SIZE_CLASSES[size])} />
      )}
    </span>
  );
}
