import type { ComponentProps, ReactNode } from 'react';
import { useId } from 'react';
import { cn } from '../../components/ui/cn.ts';

const widths = { narrow: 'max-w-2xl', default: 'max-w-5xl', wide: 'max-w-7xl' };

export interface PageProps extends ComponentProps<'div'> {
  width?: keyof typeof widths;
}

/** The gutters and rhythm of an ordinary, document-scrolling screen. */
export function Page({ width = 'default', className, ...props }: PageProps) {
  return (
    <div
      {...props}
      className={cn(
        'mx-auto flex w-full flex-col gap-8 px-4 py-6 sm:gap-10 sm:px-6 sm:py-10 lg:px-8',
        widths[width],
        className,
      )}
    />
  );
}

export interface PageHeaderProps {
  /** The page's h1. Focus moves here on navigation. */
  title: ReactNode;
  /** Small label above the title. */
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ title, eyebrow, description, actions, className }: PageHeaderProps) {
  return (
    <header className={cn('flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between', className)}>
      <div className="flex min-w-0 flex-col gap-2">
        {eyebrow ? <p className="eyebrow break-words text-accent">{eyebrow}</p> : null}
        <h1 tabIndex={-1} className="break-words">
          {title}
        </h1>
        {description ? <p className="max-w-prose text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

export interface SectionProps extends Omit<ComponentProps<'section'>, 'title'> {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

/** A titled block of a page, as a labelled region. */
export function Section({ title, description, actions, className, children, ...props }: SectionProps) {
  const id = useId();
  return (
    <section {...props} aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-4', className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-border pb-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={id}>{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
