import type { ComponentProps, ElementType } from 'react';
import { cn } from './cn.ts';

export interface CardProps extends ComponentProps<'div'> {
  as?: 'div' | 'article' | 'section' | 'li';
  /** Hover feedback, for cards that are (or contain one) link or button. */
  interactive?: boolean;
}

export function Card({ as = 'div', interactive = false, className, ...props }: CardProps) {
  // the props are those every one of these elements accepts
  const Element = as as 'div';
  return (
    <Element
      {...props}
      className={cn(
        'min-w-0 rounded-xl border border-border bg-surface',
        interactive && 'transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-md',
        className,
      )}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('flex flex-col gap-1 p-5 pb-0 last:pb-5', className)} />;
}

export function CardTitle({
  as = 'h3',
  className,
  ...props
}: ComponentProps<'h3'> & { as?: 'h2' | 'h3' | 'h4' }) {
  const Element: ElementType = as;
  return <Element {...props} className={cn('text-subheading', className)} />;
}

export function CardDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p {...props} className={cn('text-sm text-muted-foreground', className)} />;
}

export function CardBody({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('p-5', className)} />;
}

export function CardFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      {...props}
      className={cn('flex flex-wrap items-center gap-2 border-t border-border px-5 py-3', className)}
    />
  );
}
