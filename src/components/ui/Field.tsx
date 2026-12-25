import { CircleAlert } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { FieldContext, type FieldControl } from './fieldContext.ts';

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** A message makes the control invalid and announces itself. */
  error?: ReactNode;
  required?: boolean;
  /** Adds an "Optional" tag next to the label. */
  optional?: boolean;
  /** Keep the label for screen readers only. */
  hideLabel?: boolean;
  id?: string;
  className?: string;
  /** One control. Kit inputs pick up the ids by themselves; others can use the render form. */
  children: ReactNode | ((control: FieldControl) => ReactNode);
}

/** Label, hint and error around one control, with ids and `aria-describedby` wired. */
export function Field({
  label,
  hint,
  error,
  required,
  optional,
  hideLabel,
  id,
  className,
  children,
}: FieldProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;
  const control: FieldControl = {
    id: controlId,
    'aria-describedby': [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined,
    'aria-invalid': error ? true : undefined,
    required,
  };
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className={cn('flex items-baseline justify-between gap-2', hideLabel && 'sr-only')}>
        <label htmlFor={controlId} className="text-sm font-semibold">
          {label}
        </label>
        {optional ? <span className="text-xs text-muted-foreground">Optional</span> : null}
      </div>
      <FieldContext value={control}>
        {typeof children === 'function' ? children(control) : children}
      </FieldContext>
      {hint ? (
        <p id={hintId} className="text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {/* always present, so the message is announced when it appears */}
      <p
        id={errorId}
        aria-live="polite"
        className={error ? 'flex items-start gap-1.5 text-caption font-medium text-danger' : 'sr-only'}
      >
        {error ? (
          <>
            <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>{error}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}
