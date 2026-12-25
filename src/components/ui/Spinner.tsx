import { cn } from './cn.ts';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  /** Announced to screen readers. Leave out when the surrounding control already says so. */
  label?: string;
  className?: string;
}

const sizes = { sm: 'size-4', md: 'size-5', lg: 'size-8' };

export function Spinner({ size = 'md', label, className }: SpinnerProps) {
  const svg = (
    <svg
      aria-hidden="true"
      data-motion="essential"
      viewBox="0 0 24 24"
      fill="none"
      className={cn('animate-spin', sizes[size], !label && className)}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
  if (!label) return svg;
  return (
    <span role="status" className={cn('inline-flex', className)}>
      {svg}
      <span className="sr-only">{label}</span>
    </span>
  );
}
