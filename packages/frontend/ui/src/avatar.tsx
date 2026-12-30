import * as React from 'react';
import { cn } from './cn.js';

export function Avatar({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('ui-avatar', className)} {...props} />;
}

export interface AvatarImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  readonly onLoadingStatusChange?: (status: 'loading' | 'loaded' | 'error') => void;
}

export function AvatarImage({
  className,
  onLoadingStatusChange,
  onLoad,
  onError,
  ...props
}: AvatarImageProps): React.ReactElement {
  const [failed, setFailed] = React.useState(false);
  if (failed) return <></>;
  return (
    <img
      className={cn('ui-avatar__image', className)}
      onLoad={(event) => {
        onLoadingStatusChange?.('loaded');
        onLoad?.(event);
      }}
      onError={(event) => {
        setFailed(true);
        onLoadingStatusChange?.('error');
        onError?.(event);
      }}
      {...props}
    />
  );
}

export function AvatarFallback({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>): React.ReactElement {
  return <span className={cn('ui-avatar__fallback', className)} {...props} />;
}
