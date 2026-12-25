import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      {...props}
      className={cn(
        'inline-flex min-w-6 items-center justify-center rounded-sm border border-border-strong border-b-2 bg-surface px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none font-bold text-muted-foreground',
        className,
      )}
    />
  );
}
