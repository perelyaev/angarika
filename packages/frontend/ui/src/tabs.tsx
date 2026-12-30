import * as React from 'react';
import { cn } from './cn.js';

interface TabsContextValue {
  readonly value: string;
  readonly setValue: (value: string) => void;
  readonly baseId: string;
}

const TabsContext = React.createContext<TabsContextValue | null>(null);

function useTabsContext(): TabsContextValue {
  const context = React.useContext(TabsContext);
  if (context === null) throw new Error('Tabs-компоненты должны быть внутри <Tabs>');
  return context;
}

export interface TabsProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly className?: string;
  readonly children?: React.ReactNode;
}

export function Tabs({
  value: controlled,
  defaultValue = '',
  onValueChange,
  className,
  children,
}: TabsProps): React.ReactElement {
  const [uncontrolled, setUncontrolled] = React.useState(defaultValue);
  const value = controlled ?? uncontrolled;
  const baseId = React.useId();
  const setValue = React.useCallback(
    (next: string) => {
      if (controlled === undefined) setUncontrolled(next);
      onValueChange?.(next);
    },
    [controlled, onValueChange],
  );

  return (
    <TabsContext.Provider value={{ value, setValue, baseId }}>
      <div className={cn('ui-tabs', className)}>{children}</div>
    </TabsContext.Provider>
  );
}

export function TabsList({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.ReactElement {
  return <div role="tablist" className={cn('ui-tabs__list', className)} {...props} />;
}

export interface TabsTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  readonly value: string;
}

export const TabsTrigger = React.forwardRef<HTMLButtonElement, TabsTriggerProps>(
  function TabsTrigger({ value, className, onClick, ...props }, ref) {
    const { value: active, setValue, baseId } = useTabsContext();
    const selected = active === value;

    return (
      <button
        ref={ref}
        type="button"
        role="tab"
        id={`${baseId}-tab-${value}`}
        aria-controls={`${baseId}-panel-${value}`}
        aria-selected={selected}
        data-state={selected ? 'active' : 'inactive'}
        tabIndex={selected ? 0 : -1}
        className={cn('ui-tabs__trigger', className)}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented) setValue(value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          const list = event.currentTarget.parentElement;
          if (list === null) return;
          const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const index = tabs.indexOf(event.currentTarget);
          if (index < 0) return;
          event.preventDefault();
          const next = event.key === 'ArrowRight' ? index + 1 : index - 1;
          const target = tabs[(next + tabs.length) % tabs.length];
          target?.focus();
          if (target !== undefined) {
            const nextValue = target.getAttribute('data-value');
            if (nextValue !== null) setValue(nextValue);
          }
        }}
        data-value={value}
        {...props}
      />
    );
  },
);

export interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly value: string;
}

export function TabsContent({
  value,
  className,
  ...props
}: TabsContentProps): React.ReactElement | null {
  const { value: active, baseId } = useTabsContext();
  if (active !== value) return null;
  return (
    <div
      role="tabpanel"
      id={`${baseId}-panel-${value}`}
      aria-labelledby={`${baseId}-tab-${value}`}
      className={cn('ui-tabs__content', className)}
      {...props}
    />
  );
}
