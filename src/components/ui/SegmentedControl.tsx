import { LazyMotion, m, MotionConfig } from 'motion/react';
import { useId, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { transitions } from './motion.ts';
import { loadMotionFeatures } from './motionFeatures.ts';

export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  /** Accessible name of the group. */
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  size?: 'sm' | 'md';
  /** Show only the icons; the labels stay as accessible names. */
  iconOnly?: boolean;
  fullWidth?: boolean;
  className?: string;
}

/** A compact one-of-few switch. Native radios, so arrow keys work as expected. */
export function SegmentedControl<T extends string = string>({
  label,
  options,
  value,
  onValueChange,
  size = 'md',
  iconOnly = false,
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const name = useId();
  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <div
          role="radiogroup"
          aria-label={label}
          className={cn(
            'inline-flex max-w-full gap-1 rounded-lg bg-muted p-1',
            fullWidth && 'flex w-full',
            className,
          )}
        >
          {options.map((option) => {
            const checked = option.value === value;
            return (
              <label
                key={option.value}
                title={iconOnly ? option.label : undefined}
                className={cn(
                  'relative flex min-w-0 items-center justify-center gap-1.5 rounded-md px-3 font-semibold transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring [&_svg]:size-4 [&_svg]:shrink-0',
                  size === 'sm'
                    ? 'min-h-8 text-caption pointer-coarse:min-h-11'
                    : 'min-h-9 text-sm pointer-coarse:min-h-11',
                  iconOnly && 'min-w-10 px-2 pointer-coarse:min-w-11',
                  fullWidth && 'flex-1',
                  checked ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  option.disabled && 'cursor-not-allowed opacity-50',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={option.value}
                  checked={checked}
                  disabled={option.disabled}
                  onChange={() => onValueChange(option.value)}
                  className="absolute inset-0 appearance-none rounded-md opacity-0"
                />
                {checked ? (
                  <m.span
                    aria-hidden="true"
                    layoutId={`${name}-thumb`}
                    transition={transitions.base}
                    // in the dark theme raised surfaces are darker than the track, so the thumb lightens
                    className="absolute inset-0 rounded-md border border-border bg-surface-raised shadow-xs dark:border-transparent dark:bg-border-strong"
                  />
                ) : null}
                <span className="pointer-events-none relative flex min-w-0 items-center gap-1.5">
                  {option.icon}
                  <span className={iconOnly ? 'sr-only' : 'truncate'}>{option.label}</span>
                </span>
              </label>
            );
          })}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
