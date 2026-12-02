import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";

export const adminInputClass =
  "w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50";

export const adminSelectClass =
  "w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50";

export const adminTextareaClass =
  "w-full rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50";

export const adminLabelClass =
  "mb-1.5 block text-xs font-medium tracking-wide text-zinc-300";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "icon";

interface AdminButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-emerald-700 text-emerald-50 border border-emerald-600/60 hover:bg-emerald-600 shadow-xs",
  secondary:
    "bg-zinc-900 text-zinc-200 border border-zinc-700/90 hover:bg-zinc-800 hover:border-zinc-600",
  ghost:
    "bg-transparent text-zinc-400 border border-transparent hover:bg-zinc-800/80 hover:text-zinc-100",
  danger:
    "bg-red-950/60 text-red-300 border border-red-800/60 hover:bg-red-900/70 hover:text-red-100",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-8 px-2.5 text-xs gap-1.5",
  md: "h-9 px-3.5 text-sm gap-2",
  icon: "h-8 w-8 p-0 justify-center",
};

export function AdminButton({
  variant = "secondary",
  size = "md",
  loading = false,
  disabled,
  className = "",
  children,
  ...props
}: AdminButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={`inline-flex shrink-0 items-center font-medium rounded-lg transition focus-visible:ring-2 focus-visible:ring-emerald-500/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

interface AdminAlertProps {
  tone: "success" | "warning" | "error";
  title?: string;
  children: ReactNode;
  onDismiss?: () => void;
}

const ALERT_TONES = {
  success: "border-emerald-800/60 bg-emerald-950/40 text-emerald-200",
  warning: "border-amber-800/60 bg-amber-950/40 text-amber-200",
  error: "border-red-900/60 bg-red-950/40 text-red-300",
};

export function AdminAlert({
  tone,
  title,
  children,
  onDismiss,
}: AdminAlertProps) {
  const Icon = tone === "success" ? CheckCircle2 : AlertTriangle;
  return (
    <div
      className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${ALERT_TONES[tone]}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 opacity-85" />
        <div className="min-w-0">
          {title && <p className="font-semibold">{title}</p>}
          <div className={title ? "mt-1 text-xs opacity-90" : ""}>
            {children}
          </div>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="rounded-md p-1 opacity-70 transition hover:bg-black/20 hover:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

interface AdminModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  onClose: () => void;
  children: ReactNode;
}

export function AdminModal({
  open,
  title,
  subtitle,
  maxWidthClass = "max-w-lg",
  onClose,
  children,
}: AdminModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl ${maxWidthClass}`}
      >
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-zinc-800 px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-zinc-100">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs text-zinc-400">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Delete",
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <AdminModal
      open={open}
      title={title}
      maxWidthClass="max-w-md"
      onClose={loading ? () => {} : onCancel}
    >
      <div className="px-6 py-4 text-sm leading-relaxed text-zinc-300">
        {message}
      </div>
      <div className="flex justify-end gap-2 border-t border-zinc-800 px-6 py-3.5">
        <AdminButton variant="secondary" size="sm" onClick={onCancel} disabled={loading}>
          Cancel
        </AdminButton>
        <AdminButton
          variant="danger"
          size="sm"
          loading={loading}
          onClick={onConfirm}
        >
          {confirmLabel}
        </AdminButton>
      </div>
    </AdminModal>
  );
}
