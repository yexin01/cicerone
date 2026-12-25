import { useId } from 'react';
import { cn } from './cn.ts';

export interface ProgressProps {
  /** Accessible name; visible unless `hideLabel`. */
  label: string;
  /** Leave out for an indeterminate bar. */
  value?: number;
  max?: number;
  showValue?: boolean;
  hideLabel?: boolean;
  tone?: 'primary' | 'success' | 'warning' | 'danger';
  className?: string;
}

const fills = { primary: 'bg-primary', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' };

export function Progress({
  label,
  value,
  max = 100,
  showValue,
  hideLabel,
  tone = 'primary',
  className,
}: ProgressProps) {
  const id = useId();
  const determinate = value !== undefined;
  const clamped = determinate ? Math.min(max, Math.max(0, value)) : 0;
  const percent = max > 0 ? Math.round((clamped / max) * 100) : 0;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className={cn('flex items-baseline justify-between gap-2 text-sm', hideLabel && 'sr-only')}>
        <span id={id} className="font-medium">
          {label}
        </span>
        {showValue && determinate ? <span className="tabular text-muted-foreground">{percent}%</span> : null}
      </div>
      <div
        role="progressbar"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={determinate ? clamped : undefined}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          data-motion={determinate ? undefined : 'essential'}
          style={determinate ? { width: `${percent}%` } : undefined}
          className={cn(
            'h-full rounded-full',
            fills[tone],
            determinate
              ? 'transition-[width] duration-(--duration-slow) ease-emphasized'
              : 'w-2/5 animate-indeterminate',
          )}
        />
      </div>
    </div>
  );
}
