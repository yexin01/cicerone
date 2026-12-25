import { useId, type ChangeEvent, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn.ts';

export interface SwitchProps extends Omit<ComponentProps<'input'>, 'type' | 'size' | 'children' | 'role'> {
  label: ReactNode;
  description?: ReactNode;
  onCheckedChange?: (checked: boolean) => void;
  hideLabel?: boolean;
}

/** An on/off setting that applies at once. For a choice confirmed later, use `Checkbox`. */
export function Switch({
  label,
  description,
  onCheckedChange,
  onChange,
  hideLabel,
  className,
  id,
  ...props
}: SwitchProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <label
      className={cn(
        'flex min-h-6 items-start justify-between gap-4 text-sm pointer-coarse:min-h-11 pointer-coarse:py-2.5',
        props.disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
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
      <span className="relative flex h-6 w-10 shrink-0">
        <input
          {...props}
          id={inputId}
          type="checkbox"
          role="switch"
          aria-labelledby={`${inputId}-label`}
          aria-describedby={description ? `${inputId}-description` : props['aria-describedby']}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            onChange?.(event);
            onCheckedChange?.(event.target.checked);
          }}
          className="peer h-6 w-10 appearance-none rounded-full border border-input bg-muted transition-colors checked:border-primary checked:bg-primary"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 left-1 size-4 rounded-full bg-input transition-[translate,background-color] duration-(--duration-base) peer-checked:translate-x-4 peer-checked:bg-primary-foreground"
        />
      </span>
    </label>
  );
}
