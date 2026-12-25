import { Check } from 'lucide-react';
import { useContext, type ButtonHTMLAttributes, type PointerEvent, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { MenuContext, MenuRadioContext, useMenu } from './menuContext.ts';

const itemClass =
  'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left leading-snug outline-hidden select-none focus:bg-muted aria-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0';

/** Hovering moves focus, so there is only ever one highlighted item. */
function focusOnHover(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType !== 'touch') event.currentTarget.focus({ preventScroll: true });
}

type ItemButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect' | 'type' | 'role'>;

export interface MenuItemProps extends ItemButtonProps {
  onSelect?: () => void;
  icon?: ReactNode;
  /** Shown at the end of the row, e.g. a keyboard shortcut. */
  shortcut?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Text used by typeahead when the children are not plain text. */
  textValue?: string;
}

export function MenuItem({
  onSelect,
  icon,
  shortcut,
  danger,
  disabled,
  textValue,
  className,
  children,
  ...props
}: MenuItemProps) {
  const { close } = useMenu();
  return (
    <button
      {...props}
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      data-text={textValue}
      onPointerMove={focusOnHover}
      onClick={() => {
        if (disabled) return;
        // close first, so anything opened by onSelect returns focus to the menu button
        close();
        onSelect?.();
      }}
      className={cn(itemClass, danger && 'text-danger focus:bg-danger-subtle', className)}
    >
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      {shortcut ? (
        <span aria-hidden="true" className="tabular pl-4 text-xs text-muted-foreground">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}

export interface MenuCheckboxItemProps extends ItemButtonProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  textValue?: string;
}

/** Toggles without closing the menu. */
export function MenuCheckboxItem({
  checked,
  onCheckedChange,
  disabled,
  textValue,
  className,
  children,
  ...props
}: MenuCheckboxItemProps) {
  return (
    <button
      {...props}
      type="button"
      role="menuitemcheckbox"
      tabIndex={-1}
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      data-text={textValue}
      onPointerMove={focusOnHover}
      onClick={() => !disabled && onCheckedChange(!checked)}
      className={cn(itemClass, className)}
    >
      <Check aria-hidden="true" className={cn('text-primary', !checked && 'invisible')} />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

export interface MenuRadioGroupProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
}

export function MenuRadioGroup({ label, value, onValueChange, children }: MenuRadioGroupProps) {
  return (
    <MenuRadioContext value={{ value, onValueChange }}>
      <div role="group" aria-label={label} className="flex flex-col">
        <div aria-hidden="true" className="eyebrow px-2.5 pt-2 pb-1">
          {label}
        </div>
        {children}
      </div>
    </MenuRadioContext>
  );
}

export interface MenuRadioItemProps extends ItemButtonProps {
  value: string;
  icon?: ReactNode;
}

export function MenuRadioItem({ value, icon, className, children, ...props }: MenuRadioItemProps) {
  const group = useContext(MenuRadioContext);
  const menu = useContext(MenuContext);
  const checked = group?.value === value;
  return (
    <button
      {...props}
      type="button"
      role="menuitemradio"
      tabIndex={-1}
      aria-checked={checked}
      onPointerMove={focusOnHover}
      onClick={() => {
        menu?.close();
        group?.onValueChange(value);
      }}
      className={cn(itemClass, className)}
    >
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      <Check aria-hidden="true" className={cn('text-primary', !checked && 'invisible')} />
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="mx-1 my-1.5 h-px shrink-0 bg-border" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <div role="presentation" className="eyebrow px-2.5 pt-2 pb-1">
      {children}
    </div>
  );
}
