import React from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useApp } from "../store/appStore";
import type { ToastKind } from "../types/api";

const TOAST_STYLES: Record<
  ToastKind,
  { bar: string; iconColor: string; label: string; Icon: typeof CheckCircle2 }
> = {
  ok: {
    bar: "bg-[var(--accent-emerald)]",
    iconColor: "text-[var(--accent-emerald)]",
    label: "OK",
    Icon: CheckCircle2,
  },
  err: {
    bar: "bg-[var(--accent-crimson)]",
    iconColor: "text-[var(--accent-crimson)]",
    label: "ERR",
    Icon: XCircle,
  },
  warn: {
    bar: "bg-[var(--accent-amber)]",
    iconColor: "text-[var(--accent-amber)]",
    label: "WARN",
    Icon: AlertTriangle,
  },
  info: {
    bar: "bg-[var(--accent-cyan)]",
    iconColor: "text-[var(--accent-cyan)]",
    label: "INFO",
    Icon: Info,
  },
};

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div
      id="toast-container"
      className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((item) => {
        const meta = TOAST_STYLES[item.kind] ?? TOAST_STYLES.info;
        const Icon = meta.Icon;
        return (
          <div
            key={item.id}
            className="ak-toast-enter pointer-events-auto ak-panel relative overflow-hidden flex items-start gap-2.5 px-3 py-2.5 pl-4 shadow-lg"
          >
            <div className={`absolute left-0 top-0 bottom-0 w-[3px] ${meta.bar}`} />
            <Icon size={15} className={`${meta.iconColor} shrink-0 mt-0.5`} />
            <div className="flex-1 min-w-0">
              <div className="ak-mono text-[9.5px] uppercase tracking-[0.16em] text-[var(--text-dim)] leading-none mb-0.5">
                PRTS // {meta.label}
              </div>
              <div className="text-[12.5px] text-[var(--text-primary)] leading-snug break-words">
                {item.msg}
              </div>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(item.id)}
              aria-label="关闭通知"
              className="text-[var(--text-dim)] hover:text-[var(--text-primary)] p-0.5 cursor-pointer shrink-0"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
