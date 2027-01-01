import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "destructive" | "ghost";

export function Button({ variant = "secondary", style, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  const styles: Record<Variant, React.CSSProperties> = {
    primary: { background: "var(--primary)", color: "var(--primary-foreground)", border: "1px solid var(--border-strong)" },
    secondary: { background: "var(--surface-raised)", color: "var(--foreground)", border: "1px solid var(--border-strong)" },
    destructive: { background: "var(--surface-destructive)", color: "var(--destructive-text)", border: "1px solid var(--surface-destructive-border)" },
    ghost: { background: "transparent", color: "var(--foreground)", border: "1px solid var(--border)" },
  };
  return (
    <button
      {...props}
      className="nc-touch"
      style={{ borderRadius: 10, padding: "10px 14px", fontSize: 15, fontWeight: 600, cursor: "pointer", ...styles[variant], ...style }}
    />
  );
}

export function Badge({ tone = "muted", children }: { tone?: "muted" | "success" | "warning" | "destructive" | "primary"; children: ReactNode }) {
  const map: Record<string, React.CSSProperties> = {
    muted: { background: "var(--muted)", color: "var(--muted-foreground)", border: "1px solid var(--border)" },
    success: { background: "var(--surface-selected)", color: "var(--success-text)", border: "1px solid var(--border)" },
    warning: { background: "var(--surface-warning)", color: "var(--warning-text)", border: "1px solid var(--surface-warning-border)" },
    destructive: { background: "var(--surface-destructive)", color: "var(--destructive-text)", border: "1px solid var(--surface-destructive-border)" },
    primary: { background: "var(--surface-selected)", color: "var(--primary)", border: "1px solid var(--surface-selected-border)" },
  };
  return <span style={{ display: "inline-flex", alignItems: "center", borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 600, ...map[tone] }}>{children}</span>;
}

export function Card({ children, style }: { children: ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 14, padding: 14, ...style }}>{children}</div>
  );
}

const fieldStyle: React.CSSProperties = {
  width: "100%", background: "var(--surface-recessed)", color: "var(--foreground)",
  border: "1px solid var(--input)", borderRadius: 10, padding: "10px 12px",
};

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className="nc-input" style={{ ...fieldStyle, ...props.style }} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className="nc-input" style={{ ...fieldStyle, minHeight: 88, ...props.style }} />;
}

export function SegmentedControl<T extends string>({ options, value, onChange, ariaLabel }: { options: ReadonlyArray<{ value: T; label: string }>; value: T; onChange: (v: T) => void; ariaLabel?: string }) {
  return (
    <div role="tablist" aria-label={ariaLabel} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className="nc-touch"
          style={{
            borderRadius: 999, padding: "8px 14px", fontSize: 14, fontWeight: 600, cursor: "pointer",
            background: o.value === value ? "var(--primary)" : "var(--surface-raised)",
            color: o.value === value ? "var(--primary-foreground)" : "var(--foreground)",
            border: "1px solid var(--border-strong)",
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div style={{ textAlign: "center", padding: "36px 20px", color: "var(--muted-foreground)" }}>
      <div style={{ fontSize: 16, fontWeight: 600, color: "var(--foreground)" }}>{title}</div>
      {body ? <p style={{ fontSize: 14, marginTop: 8 }}>{body}</p> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </div>
  );
}

function SheetShell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "var(--surface-scrim)", display: "flex", alignItems: "flex-end" }} role="dialog" aria-modal="true" aria-label={title}>
      <div
        style={{
          width: "100%", maxHeight: "82dvh", overflowY: "auto", background: "var(--popover)",
          borderTop: "1px solid var(--border-strong)", borderRadius: "18px 18px 0 0", padding: 16,
          paddingBottom: "calc(16px + env(safe-area-inset-bottom))",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{title}</div>
          <Button variant="ghost" onClick={onClose} aria-label="Close">Close</Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export interface SheetOption { value: string; label: string; hint?: string }

/** Bottom-sheet picker replacing native select elements. */
export function SheetSelect({ label, value, options, onChange, placeholder }: { label: string; value: string | null; options: ReadonlyArray<SheetOption>; onChange: (v: string) => void; placeholder?: string }) {
  // local open state via uncontrolled wrapper handled by caller sheet below
  return <SheetSelectInner label={label} value={value} options={options} onChange={onChange} placeholder={placeholder} />;
}

import { useState } from "react";
function SheetSelectInner({ label, value, options, onChange, placeholder }: { label: string; value: string | null; options: ReadonlyArray<SheetOption>; onChange: (v: string) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);
  return (
    <>
      <button type="button" className="nc-touch" aria-haspopup="dialog" onClick={() => setOpen(true)} style={{ width: "100%", textAlign: "left", background: "var(--surface-recessed)", color: "var(--foreground)", border: "1px solid var(--input)", borderRadius: 10, padding: "10px 12px", fontSize: 16 }}>
        <span style={{ color: "var(--muted-foreground)", fontSize: 12, display: "block" }}>{label}</span>
        {selected ? selected.label : (placeholder ?? "Select…")}
      </button>
      {open ? (
        <SheetShell title={label} onClose={() => setOpen(false)}>
          {options.length === 0 ? <EmptyState title="Nothing available" body="No options were returned by the host." /> : null}
          {options.map((o) => (
            <button
              key={o.value} type="button" className="nc-touch"
              onClick={() => { onChange(o.value); setOpen(false); }}
              style={{ display: "block", width: "100%", textAlign: "left", padding: "12px 10px", borderRadius: 10, background: o.value === value ? "var(--surface-selected)" : "transparent", color: "var(--foreground)", border: "1px solid var(--border)", marginBottom: 8, fontSize: 16, cursor: "pointer" }}
            >
              <div style={{ fontWeight: 600 }}>{o.label}</div>
              {o.hint ? <div style={{ fontSize: 13, color: "var(--muted-foreground)" }}>{o.hint}</div> : null}
            </button>
          ))}
        </SheetShell>
      ) : null}
    </>
  );
}

/** Two-step confirmation dialog (replaces the native browser confirm). */
export function ConfirmDialog({ open, title, body, confirmLabel, cancelLabel = "Cancel", destructive = false, onConfirm, onCancel }: { open: boolean; title: string; body?: string; confirmLabel: string; cancelLabel?: string; destructive?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const [armed, setArmed] = useState(false);
  if (!open) return null;
  return (
    <SheetShell title={title} onClose={() => { setArmed(false); onCancel(); }}>
      {body ? <p style={{ color: "var(--muted-foreground)", fontSize: 15 }}>{body}</p> : null}
      <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
        <Button variant="ghost" style={{ flex: 1 }} onClick={() => { setArmed(false); onCancel(); }}>{cancelLabel}</Button>
        <Button
          variant={destructive ? "destructive" : "primary"} style={{ flex: 1 }}
          onClick={() => { if (!armed) { setArmed(true); return; } setArmed(false); onConfirm(); }}
        >
          {armed ? `Tap again to ${confirmLabel.toLowerCase()}` : confirmLabel}
        </Button>
      </div>
    </SheetShell>
  );
}
