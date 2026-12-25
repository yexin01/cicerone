import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn.ts';
import type { StatusTone } from './tones.ts';

export interface CalloutProps {
  tone?: StatusTone;
  title?: ReactNode;
  children?: ReactNode;
  /** A button or link under the text. */
  action?: ReactNode;
  icon?: ReactNode;
  onDismiss?: () => void;
  /** Announce it when it appears (a problem that just happened, not standing advice). */
  live?: boolean;
  className?: string;
}

const icons = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };
const styles: Record<StatusTone, string> = {
  info: 'border-info/30 bg-info-subtle [&_[data-icon]]:text-info',
  success: 'border-success/30 bg-success-subtle [&_[data-icon]]:text-success',
  warning: 'border-warning/35 bg-warning-subtle [&_[data-icon]]:text-warning',
  danger: 'border-danger/30 bg-danger-subtle [&_[data-icon]]:text-danger',
};

export function Callout({
  tone = 'info',
  title,
  children,
  action,
  icon,
  onDismiss,
  live,
  className,
}: CalloutProps) {
  const Icon = icons[tone];
  return (
    <div
      role={live ? (tone === 'danger' ? 'alert' : 'status') : undefined}
      className={cn('flex min-w-0 gap-3 rounded-lg border p-3.5 text-sm', styles[tone], className)}
    >
      <span data-icon="" aria-hidden="true" className="mt-0.5 flex shrink-0 [&_svg]:size-4.5">
        {icon ?? <Icon />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className="text-foreground">{children}</div> : null}
        {action ? <div className="mt-1.5 flex flex-wrap gap-2">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="relative -m-1 flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-foreground/8 pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </div>
  );
}
