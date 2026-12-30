import * as React from 'react';
import { cn } from './cn.js';

const TooltipContext = React.createContext<string | null>(null);

export function Tooltip({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>): React.ReactElement {
  const id = React.useId();
  return (
    <TooltipContext.Provider value={id}>
      <span className={cn('ui-tooltip', className)} {...props}>
        {children}
      </span>
    </TooltipContext.Provider>
  );
}

export function TooltipTrigger({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>): React.ReactElement {
  const id = React.useContext(TooltipContext);
  return (
    <span
      className={cn('ui-tooltip__trigger', className)}
      aria-describedby={id ?? undefined}
      {...props}
    />
  );
}

export function TooltipContent({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>): React.ReactElement {
  const id = React.useContext(TooltipContext);
  return (
    <span
      id={id ?? undefined}
      role="tooltip"
      className={cn('ui-tooltip__content', className)}
      {...props}
    />
  );
}
