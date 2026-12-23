import * as React from 'react';
import { cn } from './cn.js';

export type ToastVariant = 'default' | 'success' | 'destructive';

export interface ToastOptions {
  title?: React.ReactNode;
  description?: React.ReactNode;
  variant?: ToastVariant;
  /** 0 — не закрывать автоматически. По умолчанию 5000 мс. */
  duration?: number;
}

interface ToastRecord extends ToastOptions {
  id: string;
}

interface ToastContextValue {
  toasts: readonly ToastRecord[];
  toast: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const context = React.useContext(ToastContext);
  if (context === null) throw new Error('useToast должен вызываться внутри <ToastProvider>');
  return context;
}

export interface ToastProviderProps {
  children?: React.ReactNode;
  duration?: number;
}

let toastSequence = 0;

export function ToastProvider({
  children,
  duration = 5_000,
}: ToastProviderProps): React.ReactElement {
  const [toasts, setToasts] = React.useState<ToastRecord[]>([]);
  const timers = React.useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const dismiss = React.useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = React.useCallback(
    (options: ToastOptions): string => {
      toastSequence += 1;
      const id = `ui-toast-${String(toastSequence)}`;
      setToasts((current) => [...current, { ...options, id }]);

      const timeout = options.duration ?? duration;
      if (timeout > 0) {
        timers.current.set(
          id,
          setTimeout(() => {
            dismiss(id);
          }, timeout),
        );
      }

      return id;
    },
    [duration, dismiss],
  );

  React.useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  const value = React.useMemo(() => ({ toasts, toast, dismiss }), [toasts, toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="ui-toast-viewport"
        role="region"
        aria-label="Notifications"
        aria-live="polite"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role="status"
            className={cn('ui-toast', item.variant !== undefined && `ui-toast--${item.variant}`)}
          >
            <div className="ui-toast__body">
              {item.title !== undefined && <p className="ui-toast__title">{item.title}</p>}
              {item.description !== undefined && (
                <p className="ui-toast__description">{item.description}</p>
              )}
            </div>
            <button
              type="button"
              className="ui-toast__close"
              aria-label="Dismiss notification"
              onClick={() => {
                dismiss(item.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
