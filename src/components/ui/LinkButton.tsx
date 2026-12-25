import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'wouter';
import { buttonClass, type ButtonSize, type ButtonVariant } from './buttonStyles.ts';
import { cn } from './cn.ts';

export interface LinkButtonProps extends Omit<ComponentProps<'a'>, 'href'> {
  /** In-app path, e.g. "/plan". For external sites use `ExternalLink`. */
  to: string;
  /** Replace the history entry instead of pushing one. */
  replace?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
}

/** A client-side link that looks like a button. */
export function LinkButton({
  to,
  replace,
  variant,
  size,
  leadingIcon,
  trailingIcon,
  fullWidth,
  className,
  children,
  onClick,
  ...props
}: LinkButtonProps) {
  return (
    <Link
      {...props}
      to={to}
      replace={replace}
      onClick={onClick}
      className={cn(buttonClass({ variant, size, fullWidth }), className)}
    >
      {leadingIcon}
      {children}
      {trailingIcon}
    </Link>
  );
}
