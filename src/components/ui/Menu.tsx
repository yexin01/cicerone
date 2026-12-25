import {
  cloneElement,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from './cn.ts';
import { MenuContext } from './menuContext.ts';
import { useMergedRef } from './mergeRefs.ts';
import { pushLayer } from './overlay/layers.ts';
import type { Align, Side } from './overlay/position.ts';
import { useFloating } from './overlay/useFloating.ts';

type TriggerProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };
/** Which item gets focus when the menu opens ('menu' = none yet, for pointer users). */
type InitialFocus = 'first' | 'last' | 'menu';

export interface MenuProps {
  /** A button; it receives the menu button ARIA attributes and handlers. */
  trigger: ReactElement<TriggerProps>;
  /** Accessible name of the menu. */
  label: string;
  children: ReactNode;
  side?: Side;
  align?: Align;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
}

/** Menu button with arrow keys, Home/End, typeahead, Escape and Tab handling. */
export function Menu({
  trigger,
  label,
  children,
  side = 'bottom',
  align = 'start',
  className,
  onOpenChange,
}: MenuProps) {
  const [openAt, setOpenAt] = useState<InitialFocus | null>(null);
  const open = openAt !== null;
  const id = useId();
  const triggerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const ref = useMergedRef(triggerRef, trigger.props.ref);

  const setOpen = (next: InitialFocus | null) => {
    setOpenAt(next);
    onOpenChange?.(next !== null);
  };
  const close = () => {
    triggerRef.current?.focus();
    setOpen(null);
  };
  const dismiss = useEffectEvent((refocus: boolean) => (refocus ? close() : setOpen(null)));

  useFloating({ open, anchorRef: triggerRef, floatingRef: menuRef, side, align, offset: 6 });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!openAt || !menu) return;
    const items = menuItems(menu);
    const target = openAt === 'first' ? items[0] : openAt === 'last' ? items.at(-1) : menu;
    (target ?? menu).focus({ preventScroll: true });
  }, [openAt]);

  useLayoutEffect(() => {
    if (!open) return;
    return pushLayer({
      elements: () => [menuRef.current, triggerRef.current],
      onEscape: () => dismiss(true),
      onOutsidePress: () => dismiss(false),
    });
  }, [open]);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    trigger.props.onKeyDown?.(event);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(event.key === 'ArrowDown' ? 'first' : 'last');
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems(menuRef.current);
    const index = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };

    if (event.key === 'ArrowDown') focusAt(index + 1);
    else if (event.key === 'ArrowUp') focusAt(index < 0 ? items.length - 1 : index - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(items.length - 1);
    else if (event.key === 'Tab')
      close(); // focus is back on the trigger, Tab moves on from there
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === ' ' && !typed.current.text) return; // Space activates the item
      event.preventDefault();
      const now = Date.now();
      const previous = now - typed.current.at > 600 ? '' : typed.current.text;
      const text = previous + event.key.toLowerCase();
      typed.current = { text, at: now };
      // Repeating one letter cycles through the items that start with it.
      const repeated = [...text].every((letter) => letter === text[0]);
      const query = repeated ? (text[0] ?? '') : text;
      const start = repeated ? index + 1 : Math.max(index, 0);
      const ordered = [...items.slice(start), ...items.slice(0, start)];
      ordered
        .find((item) => (item.dataset.text ?? item.textContent).trim().toLowerCase().startsWith(query))
        ?.focus();
    }
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next && !event.currentTarget.contains(next) && next !== triggerRef.current) setOpen(null);
  };

  return (
    <MenuContext value={{ close }}>
      {cloneElement(trigger, {
        ref,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
        onKeyDown: onTriggerKeyDown,
        onClick: (event: MouseEvent<HTMLElement>) => {
          trigger.props.onClick?.(event);
          // detail 0 means the click came from Enter or Space
          if (!event.defaultPrevented) setOpen(open ? null : event.detail === 0 ? 'first' : 'menu');
        },
      })}
      {open ? (
        <div
          ref={menuRef}
          id={id}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          popover="manual"
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          className={cn(
            'z-(--z-popover) flex w-max max-w-[min(20rem,calc(100vw-1rem))] min-w-48 animate-pop-in flex-col overflow-y-auto rounded-lg border border-border bg-surface-raised p-1.5 text-sm text-foreground shadow-md outline-hidden',
            className,
          )}
        >
          {children}
        </div>
      ) : null}
    </MenuContext>
  );
}
