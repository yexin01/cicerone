import { X } from 'lucide-react';
import { useId, type ReactNode, type RefObject } from 'react';
import { cn } from './cn.ts';
import { IconButton } from './IconButton.tsx';
import { ModalSurface } from './ModalSurface.tsx';

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  side?: 'right' | 'left' | 'bottom';
  dismissable?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  hideTitle?: boolean;
  className?: string;
}

const placements = {
  right:
    'inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-[min(28rem,calc(100vw-2.5rem))] max-w-full animate-slide-in-right rounded-l-2xl border-l',
  left: 'inset-y-0 left-0 right-auto m-0 h-dvh max-h-dvh w-[min(24rem,calc(100vw-2.5rem))] max-w-full animate-slide-in-left rounded-r-2xl border-r',
  bottom:
    'inset-0 mx-auto mt-auto mb-0 max-h-[88dvh] w-full max-w-3xl animate-rise-in rounded-t-2xl border-t border-x',
};

/** Modal drawer from a side or the bottom: more room than a dialog, less context lost. */
export function Sheet({ open, ...props }: SheetProps) {
  if (!open) return null;
  return <OpenSheet {...props} />;
}

function OpenSheet({
  onOpenChange,
  title,
  description,
  children,
  footer,
  side = 'right',
  dismissable = true,
  initialFocus,
  hideTitle,
  className,
}: Omit<SheetProps, 'open'>) {
  const id = useId();
  return (
    <ModalSurface
      onDismiss={() => onOpenChange(false)}
      dismissable={dismissable}
      initialFocus={initialFocus}
      labelledBy={`${id}-title`}
      describedBy={description ? `${id}-description` : undefined}
      className={cn(placements[side], className)}
    >
      <div className={cn('flex max-h-[inherit] flex-col', side !== 'bottom' && 'h-full')}>
        <header className="flex shrink-0 items-start gap-3 border-b border-border px-5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1.5">
            <h2 id={`${id}-title`} className={cn('text-heading', hideTitle && 'sr-only')}>
              {title}
            </h2>
            {description ? (
              <p id={`${id}-description`} className="text-sm text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
          {dismissable ? (
            <IconButton label="Close" tooltip={false} onClick={() => onOpenChange(false)} className="-mr-2">
              <X aria-hidden="true" />
            </IconButton>
          ) : null}
        </header>
        <div
          data-modal-body=""
          className={cn(
            'min-h-0 flex-1 overflow-y-auto px-5 py-4',
            !footer && 'pb-[calc(1rem+env(safe-area-inset-bottom))]',
          )}
        >
          {children}
        </div>
        {footer ? (
          <footer data-modal-footer="" className="shrink-0 border-t border-border pb-safe">
            <div className="flex flex-col-reverse gap-2 px-5 py-3.5 sm:flex-row sm:justify-end">{footer}</div>
          </footer>
        ) : null}
      </div>
    </ModalSurface>
  );
}
