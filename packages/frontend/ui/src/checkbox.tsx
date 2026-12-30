import * as React from 'react';
import { cn } from './cn.js';

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly onCheckedChange?: (checked: boolean) => void;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { className, onChange, onCheckedChange, ...props },
  ref,
) {
  return (
    <span className={cn('ui-checkbox', className)}>
      <input
        ref={ref}
        type="checkbox"
        className="ui-checkbox__input"
        onChange={(event) => {
          onChange?.(event);
          if (!event.defaultPrevented) onCheckedChange?.(event.currentTarget.checked);
        }}
        {...props}
      />
      <span className="ui-checkbox__indicator" aria-hidden="true" />
    </span>
  );
});
