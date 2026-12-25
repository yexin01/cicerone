import { cn } from './cn.ts';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  /** Square button holding only an icon. */
  iconOnly?: boolean;
}

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary-hover',
  secondary: 'bg-muted text-foreground hover:bg-border',
  outline: 'border border-border-strong bg-surface text-foreground hover:border-foreground/30 hover:bg-muted',
  ghost: 'text-foreground hover:bg-muted aria-expanded:bg-muted',
  danger: 'bg-danger text-danger-foreground shadow-xs hover:brightness-110',
  link: 'text-primary underline-offset-4 hover:underline',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'min-h-9 gap-1.5 px-3 text-caption [&_svg]:size-4',
  md: 'min-h-10 gap-2 px-4 text-sm [&_svg]:size-4',
  lg: 'min-h-12 gap-2.5 px-6 text-base [&_svg]:size-5',
};

const squares: Record<ButtonSize, string> = {
  sm: 'size-9 [&_svg]:size-4',
  md: 'size-10 [&_svg]:size-5',
  lg: 'size-12 [&_svg]:size-6',
};

/** Classes that make any element (a button, a link) look like a kit button. */
export function buttonClass({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  iconOnly = false,
}: ButtonStyleOptions = {}): string {
  const isLink = variant === 'link';
  return cn(
    'relative inline-flex shrink-0 items-center justify-center rounded-md text-center leading-tight font-semibold no-underline select-none',
    'transition-[background-color,border-color,color,filter,translate] duration-(--duration-fast)',
    'disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-progress',
    !isLink && 'active:translate-y-px',
    variants[variant],
    iconOnly ? squares[size] : sizes[size],
    isLink ? 'min-h-0 px-0' : 'touch-target',
    fullWidth && 'w-full',
  );
}
