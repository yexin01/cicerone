import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from './Button.tsx';
import { cn } from './cn.ts';

export interface ErrorStateProps {
  title?: ReactNode;
  /** What happened, in plain words. */
  message: ReactNode;
  /** Technical detail, folded away. */
  details?: string | undefined;
  onRetry?: (() => void) | undefined;
  retryLabel?: string;
  /** Marks the retry button as busy. */
  retrying?: boolean;
  /** Extra way out, next to retry. */
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

/** A failed load or action, always with a way forward. */
export function ErrorState({
  title = 'Something went wrong',
  message,
  details,
  onRetry,
  retryLabel = 'Try again',
  retrying,
  action,
  compact,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex min-w-0 flex-col items-center gap-3 text-center',
        compact ? 'px-4 py-6' : 'rounded-xl border border-danger/30 bg-danger-subtle/40 px-6 py-10',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-12 items-center justify-center rounded-full bg-danger-subtle text-danger"
      >
        <TriangleAlert className="size-6" />
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-subheading">{title}</p>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry || action ? (
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          {onRetry ? (
            <Button
              variant="outline"
              onClick={onRetry}
              loading={retrying ?? false}
              leadingIcon={<RotateCcw aria-hidden="true" />}
            >
              {retryLabel}
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
      {details ? (
        <details className="w-full max-w-md text-left text-xs text-muted-foreground">
          <summary className="mx-auto w-max rounded-sm py-1 font-semibold pointer-coarse:py-3.5">
            Technical details
          </summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-3 font-mono whitespace-pre-wrap break-words">
            {details}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
