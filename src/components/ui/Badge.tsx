import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn.ts';
import { solidTone, subtleTone, textTone, type Tone } from './tones.ts';

export interface BadgeProps extends ComponentProps<'span'> {
  tone?: Tone;
  variant?: 'subtle' | 'solid' | 'outline';
  icon?: ReactNode;
}

/** A short status word: "Verified", "Estimate", "Closed Mondays". Not interactive. */
export function Badge({
  tone = 'neutral',
  variant = 'subtle',
  icon,
  className,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      {...props}
      className={cn(
        'inline-flex min-h-6 max-w-full items-center gap-1 rounded-sm px-2 py-0.5 text-xs leading-tight font-semibold [&_svg]:size-3 [&_svg]:shrink-0',
        variant === 'subtle' && subtleTone[tone],
        variant === 'solid' && solidTone[tone],
        variant === 'outline' && cn('border border-current', textTone[tone]),
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
