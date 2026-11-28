import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from 'lucide-react';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
}

interface ToastContextValue {
  push: (toast: Omit<ToastItem, 'id'>) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  warning: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setItems((prev) => [...prev.slice(-3), { ...toast, id }]);
      const duration = toast.kind === 'error' ? 5200 : 3200;
      window.setTimeout(() => dismiss(id), duration);
    },
    [dismiss],
  );

  const value: ToastContextValue = {
    push,
    success: (title, description) => push({ kind: 'success', title, description }),
    error: (title, description) => push({ kind: 'error', title, description }),
    warning: (title, description) => push({ kind: 'warning', title, description }),
    info: (title, description) => push({ kind: 'info', title, description }),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="fixed bottom-4 right-4 z-[90] flex flex-col gap-2 pointer-events-none max-w-sm w-full"
        aria-live="polite"
      >
        {items.map((item) => {
          const Icon =
            item.kind === 'success'
              ? CheckCircle2
              : item.kind === 'error'
                ? XCircle
                : item.kind === 'warning'
                  ? AlertTriangle
                  : Info;
          const colorClass =
            item.kind === 'success'
              ? 'text-emerald-500'
              : item.kind === 'error'
                ? 'text-red-500'
                : item.kind === 'warning'
                  ? 'text-amber-500'
                  : 'text-accent';

          return (
            <div
              key={item.id}
              className="pointer-events-auto cf-fade-in flex items-start gap-2.5 rounded-xl border border-line bg-surface/95 backdrop-blur-md px-3.5 py-2.5 shadow-popover"
            >
              <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${colorClass}`} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink leading-snug">
                  {item.title}
                </p>
                {item.description && (
                  <p className="mt-0.5 text-[12px] text-ink-secondary leading-snug break-words">
                    {item.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                className="rounded-md p-0.5 text-ink-muted hover:text-ink hover:bg-subtle transition-colors"
                aria-label="关闭通知"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
