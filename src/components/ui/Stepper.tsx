import { Minus, Plus } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { cn } from './cn.ts';
import { controlClass } from './fieldContext.ts';

export interface StepperProps {
  label: string;
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  hideLabel?: boolean;
  id?: string;
  className?: string;
}

const buttonClass =
  'flex size-10 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:size-11';

/** A small whole number (travellers, nights) with - and + buttons and direct typing. */
export function Stepper({
  label,
  value,
  onValueChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  disabled,
  hideLabel,
  id,
  className,
}: StepperProps) {
  const generated = useId();
  const inputId = id ?? generated;
  // what is being typed, which may be momentarily out of range ("1" on the way to "12")
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const set = (next: number) => {
    setDraft(null);
    const clamped = clamp(next);
    if (clamped !== value) onValueChange(clamped);
  };
  const typed = draft === null || draft === '' ? NaN : Number(draft);
  /** The number in the box: what is being typed once it makes sense, else the last value. */
  const current = Number.isFinite(typed) ? clamp(typed) : value;
  const commit = () => {
    if (draft !== null) set(current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit();
    else if (event.key === 'ArrowUp') set(current + step);
    else if (event.key === 'ArrowDown') set(current - step);
    else return;
    event.preventDefault();
  };
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={inputId} className={cn('text-sm font-semibold', hideLabel && 'sr-only')}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={`Decrease ${label.toLowerCase()}`}
          aria-controls={inputId}
          disabled={disabled || value <= min}
          onClick={() => set(value - step)}
          className={buttonClass}
        >
          <Minus aria-hidden="true" className="size-4" />
        </button>
        <input
          id={inputId}
          role="spinbutton"
          type="text"
          inputMode="numeric"
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max === Number.MAX_SAFE_INTEGER ? undefined : max}
          disabled={disabled}
          value={draft ?? String(value)}
          onChange={(event) => setDraft(event.target.value.replace(/[^0-9-]/g, ''))}
          onBlur={commit}
          onKeyDown={onKeyDown}
          className={cn(controlClass, 'tabular h-10 w-16 px-2 text-center pointer-coarse:h-11')}
        />
        <button
          type="button"
          aria-label={`Increase ${label.toLowerCase()}`}
          aria-controls={inputId}
          disabled={disabled || value >= max}
          onClick={() => set(value + step)}
          className={buttonClass}
        >
          <Plus aria-hidden="true" className="size-4" />
        </button>
      </div>
    </div>
  );
}
