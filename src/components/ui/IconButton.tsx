import type { ComponentProps, ReactNode } from 'react';
import { buttonClass, type ButtonSize, type ButtonVariant } from './buttonStyles.ts';
import { cn } from './cn.ts';
import { Spinner } from './Spinner.tsx';
import { Tooltip } from './Tooltip.tsx';
import type { Side } from './overlay/position.ts';

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'aria-label' | 'children'> {
  /** Accessible name, also shown as a tooltip. */
  label: string;
  /** The icon. */
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Set false where a tooltip would only repeat visible context (e.g. a dialog's close button). */
  tooltip?: boolean;
  tooltipSide?: Side;
}

export function IconButton({
  label,
  children,
  variant = 'ghost',
  size = 'md',
  loading = false,
  tooltip = true,
  tooltipSide = 'top',
  className,
  type = 'button',
  onClick,
  ...props
}: IconButtonProps) {
  const button = (
    <button
      {...props}
      type={type}
      aria-label={label}
      aria-busy={loading || undefined}
      aria-disabled={loading || props['aria-disabled']}
      onClick={loading ? (event) => event.preventDefault() : onClick}
      className={cn(buttonClass({ variant, size, iconOnly: true }), className)}
    >
      {loading ? <Spinner size="sm" /> : children}
    </button>
  );
  if (!tooltip) return button;
  return (
    // the tooltip repeats the accessible name, so it must not also describe the button
    <Tooltip content={label} side={tooltipSide} describe={false}>
      {button}
    </Tooltip>
  );
}
