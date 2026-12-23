import * as React from 'react';
import { cn } from './cn.js';

export type SkeletonProps = React.HTMLAttributes<HTMLDivElement>;

export function Skeleton({ className, ...props }: SkeletonProps) {
  return <div aria-hidden="true" className={cn('ui-skeleton', className)} {...props} />;
}
