import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

export interface SkeletonProps extends ComponentProps<'div'> {
  /** Render this many text lines, the last one shorter. */
  lines?: number;
}

const shimmer =
  'animate-shimmer rounded-md bg-muted bg-[linear-gradient(90deg,transparent_25%,color-mix(in_srgb,var(--foreground)_6%,transparent)_50%,transparent_75%)] bg-[length:200%_100%]';

/** A placeholder shaped like the content that is coming. Hidden from screen readers. */
export function Skeleton({ lines, className, ...props }: SkeletonProps) {
  if (lines === undefined) {
    return <div {...props} aria-hidden="true" className={cn(shimmer, 'h-4', className)} />;
  }
  return (
    <div {...props} aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, index) => (
        <div key={index} className={cn(shimmer, 'h-3.5', index === lines - 1 && lines > 1 && 'w-3/5')} />
      ))}
    </div>
  );
}
