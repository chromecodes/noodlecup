import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { AlertTriangle, Check, ChevronDown, X } from "lucide-react";

/* Cohesive mobile primitives for Noodlecup Mobile. One visual language:
   3-tone OKLCH zinc, hairline alpha borders, 44px+ tap targets, GPU-composited
   press/entrance motion (see theme.css), status color only via tokens.
   Sheets replace every native select/confirm; nothing here calls the wire. */

type Variant = "primary" | "secondary" | "destructive" | "ghost";

const BUTTON_VARIANTS: Record<Variant, React.CSSProperties> = {
  primary: { background: "var(--primary)", color: "var(--primary-foreground)", border: "1px solid transparent", boxShadow: "var(--shadow-card)" },
  secondary: { background: "var(--surface-raised)", color: "var(--foreground)", border: "1px solid var(--border-strong)" },
  destructive: { background: "var(--surface-destructive)", color: "var(--destructive-text)", border: "1px solid var(--surface-destructive-border)" },
  ghost: { background: "transparent", color: "var(--foreground)", border: "1px solid transparent" },
};

export function Button({ variant = "secondary", className, style, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={`nc-touch nc-press${className ? ` ${className}` : ""}`}
      style={{
        borderRadius: 12, padding: "10px 16px", fontSize: 15, fontWeight: 600,
        cursor: props.disabled ? "default" : "pointer", opacity: props.disabled ? 0.5 : 1,
        display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
        ...BUTTON_VARIANTS[variant], ...style,
      }}
    />
  );
}

export function IconButton({ label, variant = "ghost", size = 44, style, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; variant?: Variant; size?: number }) {
  return (
    <button
      {...props}
      aria-label={label}
      title={label}
      className="nc-press"
      style={{
        width: size, height: size, flexShrink: 0,
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        borderRadius: 12, cursor: props.disabled ? "default" : "pointer", opacity: props.disabled ? 0.5 : 1,
        ...BUTTON_VARIANTS[variant], ...style,
      }}
    />
  );
}

export type BadgeTone = "muted" | "success" | "warning" | "destructive" | "primary";

const BADGE_TONES: Record<BadgeTone, React.CSSProperties> = {
  muted: { background: "var(--muted)", color: "var(--muted-foreground)", border: "1px solid var(--border)" },
  success: { background: "var(--surface-selected)", color: "var(--success-text)", border: "1px solid var(--border)" },
  warning: { background: "var(--surface-warning)", color: "var(--warning-text)", border: "1px solid var(--surface-warning-border)" },
  destructive: { background: "var(--surface-destructive)", color: "var(--destructive-text)", border: "1px solid var(--surface-destructive-border)" },
  primary: { background: "var(--surface-selected)", color: "var(--primary)", border: "1px solid var(--surface-selected-border)" },
};

export function Badge({ tone = "muted", children, className, style }: { tone?: BadgeTone; children: ReactNode; className?: string; style?: React.CSSProperties }) {
  return (
    <span className={className} style={{ display: "inline-flex", alignItems: "center", gap: 5, borderRadius: 999, padding: "3px 9px", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", ...BADGE_TONES[tone], ...style }}>
      {children}
    </span>
  );
}

const DOT_TONES: Record<BadgeTone, string> = {
  muted: "var(--muted-foreground)",
  success: "var(--success)",
  warning: "var(--warning)",
  destructive: "var(--destructive)",
  primary: "var(--primary)",
};

/** Small status dot; `pulse` for live/connected states only (opacity loop). */
export function StatusDot({ tone = "muted", pulse = false }: { tone?: BadgeTone; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      className={pulse ? "nc-pulse-dot" : undefined}
      style={{ width: 8, height: 8, borderRadius: 999, background: DOT_TONES[tone], display: "inline-block", flexShrink: 0 }}
    />
  );
}

export function Card({ children, style }: { children: ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--border-hairline)", borderRadius: 16, padding: 14, boxShadow: "var(--shadow-card)", ...style }}>
      {children}
    </div>
  );
}

/** Uppercase letterspaced section label — the quietest tier of the type ramp. */
export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, margin: "2px 4px 8px" }}>
      <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--subtle-foreground)" }}>{children}</span>
      {right}
    </div>
  );
}

const fieldStyle: React.CSSProperties = {
  width: "100%", background: "var(--surface-recessed)", color: "var(--foreground)",
  border: "1px solid var(--input)", borderRadius: 12, padding: "10px 12px",
  transition: "border-color var(--dur-press) ease-out",
};

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`nc-input${props.className ? ` ${props.className}` : ""}`} style={{ ...fieldStyle, ...props.style }} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`nc-input${props.className ? ` ${props.className}` : ""}`} style={{ ...fieldStyle, minHeight: 88, ...props.style }} />;
}

export function SegmentedControl<T extends string>({ options, value, onChange, ariaLabel }: { options: ReadonlyArray<{ value: T; label: string }>; value: T; onChange: (v: T) => void; ariaLabel?: string }) {
  return (
    <div role="tablist" aria-label={ariaLabel} style={{ display: "flex", gap: 4, padding: 4, background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 13 }}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(o.value)}
            className="nc-press"
            style={{
              flex: 1, minHeight: 40, borderRadius: 9, padding: "8px 10px", fontSize: 14, fontWeight: 600, cursor: "pointer",
              background: selected ? "var(--surface-selected)" : "transparent",
              color: selected ? "var(--primary)" : "var(--muted-foreground)",
              border: `1px solid ${selected ? "var(--surface-selected-border)" : "transparent"}`,
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({ title, body, action, icon }: { title: string; body?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div style={{ textAlign: "center", padding: "36px 20px", color: "var(--muted-foreground)" }}>
      {icon ? <div style={{ display: "flex", justifyContent: "center", marginBottom: 10, color: "var(--subtle-foreground)" }}>{icon}</div> : null}
      <div style={{ fontSize: 16, fontWeight: 600, color: "var(--foreground)" }}>{title}</div>
      {body ? <p style={{ fontSize: 14, marginTop: 8, lineHeight: 1.5 }}>{body}</p> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </div>
  );
}

export function Skeleton({ h = 14, w, style }: { h?: number; w?: number | string; style?: React.CSSProperties }) {
  return <div className="nc-skeleton" aria-hidden style={{ height: h, width: w ?? "100%", ...style }} />;
}

export function ProgressBar({ valuePct, toneVar, label }: { valuePct: number | null; toneVar: string; label: string }) {
  return (
    <div role="progressbar" aria-valuenow={valuePct ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label={label} style={{ height: 6, borderRadius: 999, background: "var(--surface-recessed)", overflow: "hidden" }}>
      <div style={{ height: "100%", width: `${valuePct ?? 0}%`, background: toneVar, borderRadius: 999 }} />
    </div>
  );
}

/** Notice strip for honest status/error copy; `role` flows through for a11y. */
export function Banner({ tone = "muted", role, children }: { tone?: BadgeTone; role?: string; children: ReactNode }) {
  return (
    <div role={role} style={{ display: "flex", alignItems: "flex-start", gap: 8, borderRadius: 12, padding: "10px 12px", fontSize: 14, fontWeight: 500, lineHeight: 1.45, ...BADGE_TONES[tone], whiteSpace: "normal" }}>
      {children}
    </div>
  );
}

/* --- sheets -------------------------------------------------------------- */

export function SheetHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div style={{ padding: "6px 6px 10px 16px", display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid var(--border-hairline)" }}>
      <div aria-hidden style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", width: 36, height: 4, borderRadius: 999, background: "var(--border-strong)" }} />
      <div style={{ flex: 1, minWidth: 0, fontSize: 17, fontWeight: 700, paddingTop: 10 }}>{title}</div>
      <IconButton label="Close" onClick={onClose}><X size={18} aria-hidden /></IconButton>
    </div>
  );
}

/** Shared bottom-sheet shell: grab handle, safe-area padding, slide-up motion, Escape to close. */
export function BottomSheet({ title, onClose, children, maxHeight = "86dvh", footer }: { title: string; onClose: () => void; children: ReactNode; maxHeight?: string; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="nc-scrim-in"
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 60, background: "var(--surface-scrim)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="nc-sheet-in"
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "relative", width: "100%", maxWidth: 560, maxHeight, display: "flex", flexDirection: "column", overflow: "hidden",
          background: "var(--popover)", borderTop: "1px solid var(--border-strong)", borderRadius: "20px 20px 0 0", boxShadow: "var(--shadow-float)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <SheetHeader title={title} onClose={onClose} />
        <div style={{ overflowY: "auto", padding: "14px 16px 18px" }}>{children}</div>
        {footer ? <div style={{ padding: "10px 16px calc(14px)", borderTop: "1px solid var(--border-hairline)" }}>{footer}</div> : null}
      </div>
    </div>
  );
}

/** One tappable row for grouped cards/lists (hairline separated). */
export function ListRow({ title, subtitle, leading, trailing, onClick, ariaLabel, borderTop = true }: {
  title: ReactNode; subtitle?: ReactNode; leading?: ReactNode; trailing?: ReactNode;
  onClick?: () => void; ariaLabel?: string; borderTop?: boolean;
}) {
  const interactive = typeof onClick === "function";
  const inner = (
    <>
      {leading ? <div style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>{leading}</div> : null}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
        {subtitle ? <div style={{ fontSize: 12.5, color: "var(--muted-foreground)", marginTop: 2, lineHeight: 1.4 }}>{subtitle}</div> : null}
      </div>
      {trailing ? <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>{trailing}</div> : null}
    </>
  );
  const base: React.CSSProperties = {
    display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 48, padding: "11px 2px", textAlign: "left",
    borderTop: borderTop ? "1px solid var(--border-hairline)" : "none",
  };
  if (!interactive) return <div style={base}>{inner}</div>;
  return (
    <button type="button" aria-label={ariaLabel} onClick={onClick} className="nc-press" style={{ ...base, background: "none", border: "none", borderLeft: "none", borderRight: "none", borderBottom: "none", color: "var(--foreground)", cursor: "pointer", font: "inherit" }}>
      {inner}
    </button>
  );
}

/** iOS-style switch row (role="switch"); replaces button-as-toggle. */
export function ToggleRow({ label, hint, checked, onChange, disabled, borderTop = true }: {
  label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; borderTop?: boolean;
}) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "12px 2px", borderTop: borderTop ? "1px solid var(--border-hairline)" : "none" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{label}</div>
        {hint ? <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2, lineHeight: 1.4 }}>{hint}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="nc-press"
        style={{
          position: "relative", width: 50, height: 30, borderRadius: 999, flexShrink: 0,
          border: `1px solid ${checked ? "transparent" : "var(--border-strong)"}`,
          background: checked ? "var(--primary)" : "var(--surface-recessed)",
          opacity: disabled ? 0.5 : 1, cursor: disabled ? "default" : "pointer",
        }}
      >
        <span
          aria-hidden
          style={{
            position: "absolute", top: "50%", left: 3, width: 22, height: 22, borderRadius: 999,
            background: checked ? "var(--primary-foreground)" : "var(--muted-foreground)",
            transform: `translateY(-50%) translateX(${checked ? 20 : 0}px)`,
            transition: "transform 160ms ease-out",
          }}
        />
      </button>
    </div>
  );
}

export interface SheetOption { value: string; label: string; hint?: string }

/** Bottom-sheet picker replacing native select elements. */
export function SheetSelect({ label, value, options, onChange, placeholder }: { label: string; value: string | null; options: ReadonlyArray<SheetOption>; onChange: (v: string) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="nc-press"
        style={{ width: "100%", textAlign: "left", background: "var(--surface-recessed)", color: "var(--foreground)", border: "1px solid var(--input)", borderRadius: 12, padding: "8px 12px", fontSize: 16, minHeight: 52, cursor: "pointer" }}
      >
        <span style={{ color: "var(--muted-foreground)", fontSize: 12, display: "block" }}>{label}</span>
        <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{selected ? selected.label : (placeholder ?? "Select…")}</span>
          <ChevronDown size={16} aria-hidden style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
        </span>
      </button>
      {open ? (
        <BottomSheet title={label} onClose={() => setOpen(false)}>
          {options.length === 0 ? <EmptyState title="Nothing available" body="No options were returned by the host." /> : null}
          <div>
            {options.map((o, i) => (
              <ListRow
                key={o.value}
                borderTop={i > 0}
                title={<span style={o.value === value ? { color: "var(--primary)" } : undefined}>{o.label}</span>}
                subtitle={o.hint}
                onClick={() => { onChange(o.value); setOpen(false); }}
                trailing={o.value === value ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
              />
            ))}
          </div>
        </BottomSheet>
      ) : null}
    </>
  );
}

/** Two-step confirmation sheet (replaces native browser confirm; armed state kept). */
export function ConfirmDialog({ open, title, body, confirmLabel, cancelLabel = "Cancel", destructive = false, onConfirm, onCancel }: { open: boolean; title: string; body?: string; confirmLabel: string; cancelLabel?: string; destructive?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (open) setArmed(false); }, [open]);
  if (!open) return null;
  return (
    <BottomSheet title={title} onClose={() => { setArmed(false); onCancel(); }}>
      {destructive ? (
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 10, color: destructive ? "var(--warning-text)" : "var(--primary)" }}>
          <AlertTriangle size={26} aria-hidden />
        </div>
      ) : null}
      {body ? <p style={{ color: "var(--muted-foreground)", fontSize: 15, lineHeight: 1.5, margin: "0 0 16px", textAlign: "center" }}>{body}</p> : null}
      <div style={{ display: "flex", gap: 10 }}>
        <Button variant="secondary" style={{ flex: 1 }} onClick={() => { setArmed(false); onCancel(); }}>{cancelLabel}</Button>
        <Button
          variant={destructive ? "destructive" : "primary"} style={{ flex: 1.4 }}
          onClick={() => { if (!armed) { setArmed(true); return; } setArmed(false); onConfirm(); }}
        >
          {armed ? `Tap again to ${confirmLabel.toLowerCase()}` : confirmLabel}
        </Button>
      </div>
    </BottomSheet>
  );
}
