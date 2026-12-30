import * as React from 'react';
import { cn } from './cn.js';

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly value?: number;
  readonly max?: number;
}

export function Progress({
  value = 0,
  max = 100,
  className,
  ...props
}: ProgressProps): React.ReactElement {
  const safeMax = max > 0 ? max : 100;
  const percent = Math.min(100, Math.max(0, (value / safeMax) * 100));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={value}
      className={cn('ui-progress', className)}
      {...props}
    >
      <span className="ui-progress__bar" style={{ width: `${String(percent)}%` }} />
    </div>
  );
}
