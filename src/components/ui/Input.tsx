import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn.ts';
import { controlClass, useFieldControl } from './fieldContext.ts';

export interface InputProps extends Omit<ComponentProps<'input'>, 'size'> {
  size?: 'md' | 'lg';
  /** Icon or short text inside the box, before the value. */
  leading?: ReactNode;
  /** Icon, unit or small button inside the box, after the value. */
  trailing?: ReactNode;
  wrapperClassName?: string;
}

const heights = { md: 'h-10 px-3 pointer-coarse:h-11', lg: 'h-12 px-4 sm:text-base' };

export function Input({
  size = 'md',
  leading,
  trailing,
  className,
  wrapperClassName,
  type = 'text',
  ...props
}: InputProps) {
  const control = useFieldControl(props);
  // Always wrapped: adornments that come and go must not remount the input and lose focus.
  return (
    <div className={cn('relative flex w-full min-w-0 items-center', wrapperClassName)}>
      {leading ? (
        <span className="pointer-events-none absolute left-3 flex text-muted-foreground [&_svg]:size-4">
          {leading}
        </span>
      ) : null}
      <input
        key="input"
        {...control}
        type={type}
        className={cn(controlClass, heights[size], leading && 'pl-10', trailing && 'pr-11', className)}
      />
      {trailing ? (
        <span
          className={cn(
            'absolute flex items-center gap-1 text-sm text-muted-foreground [&>svg]:mr-1.5 [&>svg]:size-4',
            // text lines up with the leading side; buttons sit closer to the edge
            typeof trailing === 'string' ? 'right-3' : 'right-1.5',
          )}
        >
          {trailing}
        </span>
      ) : null}
    </div>
  );
}
