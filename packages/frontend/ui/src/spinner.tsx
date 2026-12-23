import * as React from 'react';
import { cn } from './cn.js';

export interface SpinnerProps extends React.HTMLAttributes<HTMLSpanElement> {
  label?: string;
}

export function Spinner({ label = 'Загрузка', className, ...props }: SpinnerProps) {
  return (
    <span role="status" aria-label={label} className={cn('ui-spinner', className)} {...props} />
  );
}
