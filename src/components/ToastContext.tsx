import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: number;
  variant: ToastVariant;
  title?: string;
  message: string;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = Date.now() + Math.floor(Math.random() * 10000);
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      window.setTimeout(() => dismiss(id), 4500);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2.5 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
        >
          {toasts.map((t) => {
            const palette =
              t.variant === 'success'
                ? 'border-emerald-500/40 bg-white dark:bg-[#0d1626] text-emerald-800 dark:text-emerald-300'
                : t.variant === 'error'
                  ? 'border-rose-500/45 bg-white dark:bg-[#1a111a] text-rose-800 dark:text-rose-300'
                  : t.variant === 'warning'
                    ? 'border-amber-500/45 bg-white dark:bg-[#191612] text-amber-800 dark:text-amber-300'
                    : 'border-cyan-500/40 bg-white dark:bg-[#0d1626] text-slate-800 dark:text-cyan-200';
            const Icon =
              t.variant === 'success'
                ? CheckCircle2
                : t.variant === 'error' || t.variant === 'warning'
                  ? AlertCircle
                  : Info;

            return (
              <div
                key={t.id}
                className={`pointer-events-auto rounded-xl border px-3.5 py-3 shadow-lg backdrop-blur-md flex items-start gap-2.5 text-xs ${palette}`}
              >
                <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  {t.title && <div className="font-semibold mb-0.5">{t.title}</div>}
                  <div className="leading-relaxed opacity-95 break-words">{t.message}</div>
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss notification"
                  className="p-0.5 rounded opacity-60 hover:opacity-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
};

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      pushToast: () => {},
    };
  }
  return ctx;
}
