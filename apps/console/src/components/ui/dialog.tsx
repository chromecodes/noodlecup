import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ComponentProps, ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn.js";

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogClose = BaseDialog.Close;

export function DialogContent({
  className,
  children,
  title,
  onClose,
}: {
  className?: string;
  children: ReactNode;
  title?: string;
  onClose?: () => void;
}) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs" />
      <BaseDialog.Popup
        className={cn(
          "fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-5 text-[var(--foreground)] shadow-2xl outline-none",
          className,
        )}
      >
        {title ? (
          <div className="mb-3 flex items-center justify-between gap-2">
            <BaseDialog.Title className="text-base font-semibold tracking-tight">{title}</BaseDialog.Title>
            <BaseDialog.Close
              aria-label="Close"
              onClick={onClose}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            >
              <X className="h-4 w-4" />
            </BaseDialog.Close>
          </div>
        ) : null}
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof BaseDialog.Description>) {
  return <BaseDialog.Description className={cn("text-xs text-[var(--muted-foreground)]", className)} {...props} />;
}
