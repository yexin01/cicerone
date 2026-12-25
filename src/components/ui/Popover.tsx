import {
  cloneElement,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from './cn.ts';
import { useMergedRef } from './mergeRefs.ts';
import { getTabbable } from './overlay/focus.ts';
import { pushLayer } from './overlay/layers.ts';
import type { Align, Side } from './overlay/position.ts';
import { useFloating } from './overlay/useFloating.ts';

type TriggerProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };

export interface PopoverProps {
  /** A button. It receives `aria-expanded`, `aria-haspopup` and the click handler. */
  trigger: ReactElement<TriggerProps>;
  /** Accessible name of the popover. */
  label: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: Side;
  align?: Align;
  className?: string;
}

function Content({ close, children }: { close: () => void; children: PopoverProps['children'] }) {
  return typeof children === 'function' ? children(close) : children;
}

/** Non-modal floating panel. Closes on Escape, outside press or when focus moves elsewhere. */
export function Popover({
  trigger,
  label,
  children,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  side = 'bottom',
  align = 'center',
  className,
}: PopoverProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const open = controlled ?? uncontrolled;
  const id = useId();
  const triggerRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const ref = useMergedRef(triggerRef, trigger.props.ref);

  const setOpen = (next: boolean) => {
    setUncontrolled(next);
    onOpenChange?.(next);
  };
  const close = () => {
    triggerRef.current?.focus();
    setOpen(false);
  };
  const dismiss = useEffectEvent((refocus: boolean) => (refocus ? close() : setOpen(false)));

  useFloating({ open, anchorRef: triggerRef, floatingRef: panelRef, side, align });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const remove = pushLayer({
      elements: () => [panel, triggerRef.current],
      onEscape: () => dismiss(true),
      onOutsidePress: () => dismiss(false),
    });
    (getTabbable(panel)[0] ?? panel).focus({ preventScroll: true });
    return remove;
  }, [open]);

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next && !event.currentTarget.contains(next) && next !== triggerRef.current) setOpen(false);
  };

  return (
    <>
      {cloneElement(trigger, {
        ref,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
        onClick: (event: MouseEvent<HTMLElement>) => {
          trigger.props.onClick?.(event);
          if (!event.defaultPrevented) setOpen(!open);
        },
      })}
      {open ? (
        <div
          ref={panelRef}
          id={id}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          popover="manual"
          onBlur={onBlur}
          className={cn(
            'z-(--z-popover) w-72 max-w-[calc(100vw-1rem)] animate-pop-in overflow-y-auto rounded-lg border border-border bg-surface-raised p-4 text-sm text-foreground shadow-md',
            className,
          )}
        >
          <Content close={close}>{children}</Content>
        </div>
      ) : null}
    </>
  );
}
