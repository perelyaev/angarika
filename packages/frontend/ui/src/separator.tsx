import * as React from 'react';
import { cn } from './cn.js';

export interface SeparatorProps extends React.HTMLAttributes<HTMLHRElement> {
  orientation?: 'horizontal' | 'vertical';
}

export function Separator({ orientation = 'horizontal', className, ...props }: SeparatorProps) {
  return (
    <hr
      role="separator"
      aria-orientation={orientation}
      className={cn('ui-separator', `ui-separator--${orientation}`, className)}
      {...props}
    />
  );
}
