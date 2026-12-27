import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Shared Settings layout primitives (blueprint §Part 2.1) — every settings
 * section composes these instead of hand-rolled Card walls so spacing,
 * borders, and hierarchy stay identical across all 15 sections. Strictly
 * token-styled: zero hardcoded colors, zero native controls.
 */

/**
 * Bordered group container: uppercase micro section title + optional
 * description, with children separated by hairline dividers. When `divided`
 * is false (e.g. free-form grids inside one group) children render as-is.
 */
export function SettingsGroup({
  title,
  description,
  actions,
  divided = true,
  className,
  children,
}: {
  title?: string;
  description?: ReactNode;
  /** Optional right-aligned header controls (e.g. an "Add" button). */
  actions?: ReactNode;
  divided?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const hasHeader = Boolean(title || description || actions);
  return (
    <section
      className={cn(
        "overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)]",
        className,
      )}
    >
      {hasHeader ? (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[var(--border-hairline)] px-4 py-3">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={divided ? "divide-y divide-[var(--border-hairline)]" : undefined}>{children}</div>
    </section>
  );
}

/**
 * Spacious settings row: title / optional concise description / optional meta
 * on the left, actions or a control on the right. Wraps gracefully on narrow
 * widths.
 */
export function SettingsRow({
  title,
  description,
  meta,
  actions,
  htmlFor,
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Small inline status line under the description (badges, hints). */
  meta?: ReactNode;
  /** Right-aligned control cluster; falls back to `children` when omitted. */
  actions?: ReactNode;
  /** Wire the row title to a control id for a11y. */
  htmlFor?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5", className)}>
      <div className="min-w-0 flex-1 basis-56">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-[13px] font-medium text-[var(--foreground)]">
            {title}
          </label>
        ) : (
          <div className="text-[13px] font-medium text-[var(--foreground)]">{title}</div>
        )}
        {description ? (
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{description}</p>
        ) : null}
        {meta ? <div className="mt-1.5">{meta}</div> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions ?? children}</div>
    </div>
  );
}

/** Vertical field layout for inputs/selects living inside a row or grid. */
export function SettingsField({
  label,
  htmlFor,
  hint,
  className,
  children,
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      {label && htmlFor ? (
        <label htmlFor={htmlFor} className="mb-1 block text-[13px] font-medium text-[var(--foreground)]">
          {label}
        </label>
      ) : label ? (
        <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">{label}</div>
      ) : null}
      {children}
      {hint ? <p className="mt-1 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">{hint}</p> : null}
    </div>
  );
}

/** Calm dashed empty state with a monochrome icon and optional CTA. */
export function SettingsEmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1.5 rounded-[var(--radius)] border border-dashed border-[var(--border)] px-6 py-10 text-center",
        className,
      )}
    >
      <div className="text-[var(--subtle-foreground)] [&>svg]:h-5 [&>svg]:w-5" aria-hidden="true">
        {icon}
      </div>
      <div className="text-[13px] font-medium text-[var(--foreground)]">{title}</div>
      {description ? (
        <p className="max-w-sm text-xs leading-relaxed text-[var(--muted-foreground)]">{description}</p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

/** Consistent search / filter / primary-action bar for list-heavy sections. */
export function SettingsToolbar({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>{children}</div>
  );
}

/** Section header: page title, one-line description, hairline separator. */
export function SettingsPageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-5 border-b border-[var(--border-hairline)] pb-4">
      <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">{title}</h1>
      {description ? <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{description}</p> : null}
    </header>
  );
}
