import type { ElementType, ReactNode } from 'react';
import { cn } from './cn.ts';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** The next step: a button or link. */
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  /** Less padding, for panels and cards. */
  compact?: boolean;
  className?: string;
}

/** Nothing here yet: say what belongs here and how to get it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  headingLevel = 2,
  compact,
  className,
}: EmptyStateProps) {
  const Heading = `h${headingLevel}` as ElementType;
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col items-center gap-3 text-center',
        compact ? 'px-4 py-8' : 'rounded-xl border border-dashed border-border-strong px-6 py-12',
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="flex size-12 items-center justify-center rounded-full bg-primary-subtle text-primary [&_svg]:size-6"
        >
          {icon}
        </span>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <Heading className="text-subheading">{title}</Heading>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
