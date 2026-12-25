import { cn } from './cn.ts';
import { Spinner } from './Spinner.tsx';

export interface LoadingBlockProps {
  label?: string;
  hideLabel?: boolean;
  className?: string;
}

/** A centred spinner for a region that is loading. Prefer `Skeleton` when the shape is known. */
export function LoadingBlock({ label = 'Loading', hideLabel, className }: LoadingBlockProps) {
  return (
    <div
      role="status"
      className={cn(
        'flex min-h-32 flex-col items-center justify-center gap-3 p-6 text-muted-foreground',
        className,
      )}
    >
      <Spinner size="lg" className="text-primary" />
      <span className={cn('text-sm', hideLabel && 'sr-only')}>{label}</span>
    </div>
  );
}
