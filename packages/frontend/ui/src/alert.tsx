import * as React from 'react';
import { cn } from './cn.js';

export type AlertVariant = 'info' | 'success' | 'warning' | 'error';

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: AlertVariant;
}

export function Alert({ variant = 'info', className, ...props }: AlertProps) {
  return (
    <div role="alert" className={cn('ui-alert', `ui-alert--${variant}`, className)} {...props} />
  );
}

export function AlertTitle({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('ui-alert-title', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('ui-alert-description', className)} {...props} />;
}
