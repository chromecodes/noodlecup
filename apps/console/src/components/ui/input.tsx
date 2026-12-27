import type { InputHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/cn.js";

const fieldBase =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none transition focus:border-[var(--ring)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]/35 disabled:opacity-40";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldBase, "px-2.5 py-1.5 text-sm", className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(fieldBase, "resize-none px-2.5 py-1.5 text-sm", className)} {...props} />;
}
