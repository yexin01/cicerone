import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type HTMLAttributes,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from './cn.ts';
import { useMergedRef } from './mergeRefs.ts';
import { pushLayer } from './overlay/layers.ts';
import type { Side } from './overlay/position.ts';
import { useFloating } from './overlay/useFloating.ts';
import { createTooltipTimer } from './tooltipTimer.ts';

const OPEN_DELAY = 350;
const CLOSE_DELAY = 120;

type TriggerProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };

export interface TooltipProps {
  content: ReactNode;
  /** A single focusable element (button, link, input). */
  children: ReactElement<TriggerProps>;
  side?: Side;
  /** Link the text to the trigger as its description. Turn off when it repeats the name. */
  describe?: boolean;
  className?: string;
}

/**
 * A hint on hover and keyboard focus. Never the only way to get information: touch screens do not
 * show it.
 */
export function Tooltip({ content, children, side = 'top', describe = true, className }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const anchorRef = useRef<HTMLElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [timer] = useState(createTooltipTimer);
  const ref = useMergedRef(anchorRef, children.props.ref);

  const show = (delay: number) => timer.schedule(() => setOpen(true), timer.openDelay(delay));
  const hideSoon = () => timer.schedule(() => setOpen(false), CLOSE_DELAY);
  const hideNow = () => {
    timer.cancel();
    setOpen(false);
  };

  useEffect(() => () => timer.cancel(), [timer]);

  useFloating({ open, anchorRef, floatingRef: tipRef, side, offset: 8 });

  useLayoutEffect(() => {
    if (!open) return;
    const remove = pushLayer({
      elements: () => [tipRef.current, anchorRef.current],
      onEscape: () => setOpen(false),
    });
    return () => {
      timer.closed();
      remove();
    };
  }, [open, timer]);

  const trigger = cloneElement(children, {
    ref,
    'aria-describedby': describe
      ? cn(children.props['aria-describedby'], id)
      : children.props['aria-describedby'],
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      children.props.onPointerEnter?.(event);
      if (event.pointerType !== 'touch') show(OPEN_DELAY);
    },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => {
      children.props.onPointerLeave?.(event);
      hideSoon();
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      children.props.onFocus?.(event);
      if (isKeyboardFocus(event.target)) show(0);
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      children.props.onBlur?.(event);
      hideNow();
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      hideNow();
      children.props.onClick?.(event);
    },
  });

  return (
    <>
      {trigger}
      {open || describe ? (
        <span
          ref={tipRef}
          id={id}
          role="tooltip"
          popover="manual"
          hidden={!open}
          // hoverable, so it can be read with screen magnification
          onPointerEnter={() => timer.cancel()}
          onPointerLeave={hideSoon}
          className={cn(
            'z-(--z-popover) w-max max-w-64 rounded-md bg-foreground px-2.5 py-1.5 text-xs leading-snug font-medium text-background shadow-md',
            open && 'block animate-fade-in',
            className,
          )}
        >
          {content}
        </span>
      ) : null}
    </>
  );
}

function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}
