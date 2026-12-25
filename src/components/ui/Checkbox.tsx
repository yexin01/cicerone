import { Check, Minus } from 'lucide-react';
import { useEffect, useId, useRef, type ChangeEvent, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { useMergedRef } from './mergeRefs.ts';

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type' | 'size' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
  /** The mixed state of a "select all" box. */
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  hideLabel?: boolean;
}

export function Checkbox({
  label,
  description,
  indeterminate = false,
  onCheckedChange,
  onChange,
  hideLabel,
  className,
  ref: callerRef,
  id,
  ...props
}: CheckboxProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const inner = useRef<HTMLInputElement>(null);
  const ref = useMergedRef(inner, callerRef);

  useEffect(() => {
    if (inner.current) inner.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <label
      className={cn(
        'group flex min-h-6 items-start gap-3 text-sm pointer-coarse:min-h-11 pointer-coarse:py-2.5',
        props.disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      <span className="relative mt-px flex size-5 shrink-0">
        <input
          {...props}
          ref={ref}
          id={inputId}
          type="checkbox"
          aria-labelledby={`${inputId}-label`}
          aria-describedby={description ? `${inputId}-description` : props['aria-describedby']}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            onChange?.(event);
            onCheckedChange?.(event.target.checked);
          }}
          className="peer size-5 appearance-none rounded-sm border border-input bg-surface transition-colors checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary"
        />
        <Check
          aria-hidden="true"
          strokeWidth={3}
          className="pointer-events-none absolute inset-0 m-auto size-3.5 text-primary-foreground opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-0"
        />
        <Minus
          aria-hidden="true"
          strokeWidth={3}
          className="pointer-events-none absolute inset-0 m-auto size-3.5 text-primary-foreground opacity-0 peer-indeterminate:opacity-100"
        />
      </span>
      <span className={cn('flex min-w-0 flex-col', hideLabel && 'sr-only')}>
        <span id={`${inputId}-label`} className="font-medium">
          {label}
        </span>
        {description ? (
          <span id={`${inputId}-description`} className="text-caption text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}
