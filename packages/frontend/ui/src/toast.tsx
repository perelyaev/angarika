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

  const dismiss = React.useCallback((id: string) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = React.useCallback((options: ToastOptions): string => {
    toastSequence += 1;
    const id = `ui-toast-${String(toastSequence)}`;
    setToasts((current) => [...current, { ...options, id }]);
    return id;
  }, []);

  const value = React.useMemo(() => ({ toasts, toast, dismiss }), [toasts, toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="ui-toast-viewport" role="region" aria-label="Notifications">
        {toasts.map((item) => (
          <ToastItem key={item.id} item={item} defaultDuration={duration} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

interface ToastItemProps {
  item: ToastRecord;
  defaultDuration: number;
  onDismiss: (id: string) => void;
}

function ToastItem({ item, defaultDuration, onDismiss }: ToastItemProps): React.ReactElement {
  const timeout = item.duration ?? defaultDuration;
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const paused = hovered || focused;
  const remaining = React.useRef(timeout);

  React.useEffect(() => {
    remaining.current = timeout;
  }, [timeout]);

  React.useEffect(() => {
    if (paused || timeout <= 0) return undefined;

    const startedAt = Date.now();
    const timer = setTimeout(() => {
      onDismiss(item.id);
    }, remaining.current);

    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt));
    };
  }, [paused, timeout, onDismiss, item.id]);

  const role = item.variant === 'destructive' ? 'alert' : 'status';

  return (
    <div
      role={role}
      aria-atomic="true"
      className={cn('ui-toast', item.variant !== undefined && `ui-toast--${item.variant}`)}
      onMouseEnter={() => {
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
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
          onDismiss(item.id);
        }}
      >
        ×
      </button>
    </div>
  );
}
