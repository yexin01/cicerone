import { X } from 'lucide-react';
import { useId, type ReactNode, type RefObject } from 'react';
import { cn } from './cn.ts';
import { IconButton } from './IconButton.tsx';
import { ModalSurface } from './ModalSurface.tsx';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons. Put the primary action last; on phones it is stacked on top. */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** `false`: no close button, Escape and backdrop do nothing. */
  dismissable?: boolean;
  /** Focused on open; otherwise `[data-autofocus]`, else the first control. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Keep the title for screen readers only. */
  hideTitle?: boolean;
  className?: string;
}

const widths = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' };

/** Modal dialog; on phones it is a bottom sheet. */
export function Dialog({ open, ...props }: DialogProps) {
  if (!open) return null;
  return <OpenDialog {...props} />;
}

function OpenDialog({
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissable = true,
  initialFocus,
  hideTitle,
  className,
}: Omit<DialogProps, 'open'>) {
  const id = useId();
  return (
    <ModalSurface
      onDismiss={() => onOpenChange(false)}
      dismissable={dismissable}
      initialFocus={initialFocus}
      labelledBy={`${id}-title`}
      describedBy={description ? `${id}-description` : undefined}
      className={cn(
        // phones: docked to the bottom edge
        'inset-0 mx-0 mt-auto mb-0 max-h-[92dvh] w-full max-w-full animate-rise-in rounded-t-2xl rounded-b-none border-t',
        'sm:m-auto sm:max-h-[min(85dvh,46rem)] sm:w-[calc(100%-3rem)] sm:animate-pop-in sm:rounded-2xl sm:border',
        widths[size],
        className,
      )}
    >
      <div className="flex max-h-[inherit] flex-col">
        <span
          aria-hidden="true"
          className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border-strong sm:hidden"
        />
        <header
          className={cn(
            'flex shrink-0 items-start gap-3 px-5 pt-3 sm:px-6 sm:pt-5',
            hideTitle && !dismissable && 'sr-only',
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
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
            'min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6',
            !footer && 'pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
          )}
        >
          {children}
        </div>
        {footer ? (
          <footer data-modal-footer="" className="shrink-0 border-t border-border pb-safe">
            <div className="flex flex-col-reverse gap-2 px-5 py-3.5 sm:flex-row sm:justify-end sm:px-6">
              {footer}
            </div>
          </footer>
        ) : null}
      </div>
    </ModalSurface>
  );
}
