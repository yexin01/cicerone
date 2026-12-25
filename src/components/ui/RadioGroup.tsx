import { useId, useState, type ReactNode } from 'react';
import { cn } from './cn.ts';

export interface RadioOption<T extends string = string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<T extends string = string> {
  label: ReactNode;
  options: readonly RadioOption<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  name?: string;
  /** "cards" draws each option as a selectable tile. */
  variant?: 'list' | 'cards';
  orientation?: 'vertical' | 'horizontal';
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  hideLabel?: boolean;
  className?: string;
}

export function RadioGroup<T extends string = string>({
  label,
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  variant = 'list',
  orientation = 'vertical',
  hint,
  error,
  required,
  disabled,
  hideLabel,
  className,
}: RadioGroupProps<T>) {
  const id = useId();
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const selected = value ?? uncontrolled;
  return (
    <fieldset
      className={cn('min-w-0', className)}
      disabled={disabled}
      aria-describedby={[hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined}
    >
      <legend className={cn('mb-2 text-sm font-semibold', hideLabel && 'sr-only')}>{label}</legend>
      <div
        className={cn(
          'flex gap-2',
          orientation === 'vertical' ? 'flex-col' : 'flex-row flex-wrap',
          variant === 'list' && orientation === 'horizontal' && 'gap-x-5',
        )}
      >
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              'flex min-h-6 items-start gap-3 text-sm pointer-coarse:min-h-11 pointer-coarse:py-2.5',
              variant === 'cards' &&
                'flex-1 rounded-lg border border-border-strong bg-surface p-3 transition-colors hover:bg-muted has-checked:border-primary has-checked:bg-primary-subtle has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
              (option.disabled || disabled) && 'cursor-not-allowed opacity-60',
            )}
          >
            <input
              type="radio"
              name={name ?? id}
              value={option.value}
              checked={selected === option.value}
              disabled={option.disabled}
              required={required}
              aria-labelledby={`${id}-${option.value}-label`}
              aria-describedby={option.description ? `${id}-${option.value}-description` : undefined}
              onChange={() => {
                setUncontrolled(option.value);
                onValueChange?.(option.value);
              }}
              className={cn(
                'mt-px size-5 shrink-0 appearance-none rounded-full border border-input bg-surface transition-[border-width,border-color] checked:border-6 checked:border-primary',
                variant === 'cards' && 'focus-visible:outline-hidden',
              )}
            />
            {option.icon ? (
              <span aria-hidden="true" className="mt-0.5 flex text-muted-foreground [&_svg]:size-4">
                {option.icon}
              </span>
            ) : null}
            <span className="flex min-w-0 flex-col">
              <span id={`${id}-${option.value}-label`} className="font-medium">
                {option.label}
              </span>
              {option.description ? (
                <span id={`${id}-${option.value}-description`} className="text-caption text-muted-foreground">
                  {option.description}
                </span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-caption font-medium text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
