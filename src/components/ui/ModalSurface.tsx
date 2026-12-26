import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from './cn.ts';
import { useScrollLock } from './hooks/useScrollLock.ts';
import { getTabbable, trapTab } from './overlay/focus.ts';
import { pushLayer } from './overlay/layers.ts';
import { registerModal } from './overlay/modalStack.ts';

export interface ModalSurfaceProps {
  onDismiss: () => void;
  /** Escape and backdrop presses dismiss. */
  dismissable: boolean;
  initialFocus?: RefObject<HTMLElement | null> | undefined;
  labelledBy: string;
  describedBy?: string | undefined;
  className: string;
  children: ReactNode;
}

/**
 * The shared engine of `Dialog` and `Sheet`: a native modal `<dialog>` with focus moved in, kept in
 * and handed back. Mounted only while open.
 */
export function ModalSurface({
  onDismiss,
  dismissable,
  initialFocus,
  labelledBy,
  describedBy,
  className,
  children,
}: ModalSurfaceProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // read during the first render, before anything inside can take focus
  const [returnTo] = useState(() => document.activeElement as HTMLElement | null);
  const pressedBackdrop = useRef(false);
  const dismiss = useEffectEvent(() => {
    if (dismissable) onDismiss();
  });
  const focusFirst = useEffectEvent((dialog: HTMLDialogElement) => {
    const within = (selector: string) => {
      const area = dialog.querySelector(selector);
      return area ? getTabbable(area)[0] : undefined;
    };
    const target =
      initialFocus?.current ??
      dialog.querySelector<HTMLElement>('[data-autofocus]') ??
      within('[data-modal-body]') ??
      within('[data-modal-footer]') ??
      dialog;
    target.focus();
  });

  useScrollLock(true);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    focusFirst(dialog);
    const unregister = registerModal(dialog);
    const removeLayer = pushLayer({ elements: () => [dialog], onEscape: () => dismiss(), modal: true });
    return () => {
      removeLayer();
      unregister();
      dialog.close();
      if (returnTo?.isConnected) returnTo.focus();
    };
  }, [returnTo]);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (ref.current) trapTab(event, ref.current);
  };
  // only a press that starts and ends on the backdrop counts (not a text selection dragged out)
  const onMouseDown = (event: MouseEvent) => {
    pressedBackdrop.current = event.target === ref.current;
  };
  const onClick = (event: MouseEvent) => {
    if (pressedBackdrop.current && event.target === ref.current && dismissable) onDismiss();
  };

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onKeyDown={onKeyDown}
      onMouseDown={onMouseDown}
      onClick={onClick}
      // close requests that do not come from a key press (e.g. the Android back gesture)
      onCancel={(event) => {
        // closing a file picker inside the dialog sends the same event up from its input
        if (event.target !== ref.current) return;
        event.preventDefault();
        if (dismissable) onDismiss();
      }}
      // the browser closed it anyway: keep our state in step
      onClose={(event) => {
        if (event.target === ref.current && !ref.current.open) onDismiss();
      }}
      className={cn(
        'fixed border-border bg-surface-raised p-0 text-foreground shadow-lg outline-hidden backdrop:bg-overlay backdrop:animate-fade-in',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
