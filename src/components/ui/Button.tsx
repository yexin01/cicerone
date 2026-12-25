import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { buttonClass, type ButtonSize, type ButtonVariant } from './buttonStyles.ts';
import { cn } from './cn.ts';
import { Spinner } from './Spinner.tsx';

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner over the label, keeps the width, blocks clicks and sets `aria-busy`. */
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
}

function block(event: MouseEvent) {
  event.preventDefault();
}

/** `type` defaults to "button": pass `type="submit"` for the form's submit button. */
export function Button({
  variant,
  size = 'md',
  loading = false,
  leadingIcon,
  trailingIcon,
  fullWidth,
  className,
  children,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      aria-busy={loading || undefined}
      // aria-disabled rather than disabled, so focus stays on the button while it works
      aria-disabled={loading || props['aria-disabled']}
      onClick={loading ? block : onClick}
      className={cn(buttonClass({ variant, size, fullWidth }), className)}
    >
      {loading ? (
        <span className="absolute inset-0 grid place-items-center">
          <Spinner size={size === 'lg' ? 'md' : 'sm'} />
        </span>
      ) : null}
      {/* opacity, not visibility: the label stays in the accessible name */}
      <span className={cn('inline-flex items-center justify-center gap-[inherit]', loading && 'opacity-0')}>
        {leadingIcon}
        {children}
        {trailingIcon}
      </span>
    </button>
  );
}
