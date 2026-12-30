import * as React from 'react';
import { cn } from './cn.js';

export interface SwitchProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'onChange'
> {
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { className, checked: controlled, defaultChecked = false, onCheckedChange, onClick, ...props },
  ref,
) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultChecked);
  const checked = controlled ?? uncontrolled;

  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      data-state={checked ? 'checked' : 'unchecked'}
      className={cn('ui-switch', className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        const next = !checked;
        if (controlled === undefined) setUncontrolled(next);
        onCheckedChange?.(next);
      }}
      {...props}
    >
      <span className="ui-switch__thumb" aria-hidden="true" />
    </button>
  );
});
