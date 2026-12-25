import { cn } from '../../components/ui/cn.ts';

/**
 * A "C" drawn as a route: a start stop, a leg around, and the destination in the accent colour.
 * public/favicon.svg is the same drawing with fixed colours.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={cn('size-8 shrink-0', className)}>
      <rect width="32" height="32" rx="9" className="fill-primary" />
      <path
        d="M21.5 10.2A8 8 0 1 0 21.5 21.8"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        className="stroke-primary-foreground"
      />
      <circle cx="21.5" cy="10.2" r="2.6" className="fill-primary-foreground" />
      <circle
        cx="21.5"
        cy="21.8"
        r="3.4"
        strokeWidth="1.6"
        className="fill-accent stroke-primary-foreground"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark />
      {/* too narrow for the word beside the header buttons; it stays in the link's name */}
      <span className="text-lg font-bold tracking-tight max-[22rem]:sr-only">Cicerone</span>
    </span>
  );
}
