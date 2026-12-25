import { Check, X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn.ts';

const chipClass =
  'inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-caption font-semibold [&_svg]:size-3.5 [&_svg]:shrink-0';

export interface ChipProps extends ComponentProps<'span'> {
  icon?: ReactNode;
  /** Adds a remove button. */
  onRemove?: () => void;
  /** Accessible name of the remove button, e.g. "Remove Museums". */
  removeLabel?: string;
}

/** A tag: an interest, an applied filter, a companion. */
export function Chip({ icon, onRemove, removeLabel = 'Remove', className, children, ...props }: ChipProps) {
  return (
    <span {...props} className={cn(chipClass, 'border-border bg-surface', onRemove && 'pr-1', className)}>
      {icon}
      <span className="truncate">{children}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className="relative flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

export interface ToggleChipProps extends Omit<ComponentProps<'button'>, 'aria-pressed' | 'type'> {
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  icon?: ReactNode;
}

/** A selectable tag (interests, diets). The tick keeps the state visible without colour. */
export function ToggleChip({
  selected,
  onSelectedChange,
  icon,
  className,
  children,
  onClick,
  ...props
}: ToggleChipProps) {
  return (
    <button
      {...props}
      type="button"
      aria-pressed={selected}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onSelectedChange(!selected);
      }}
      className={cn(
        chipClass,
        'min-h-9 transition-colors pointer-coarse:min-h-11 disabled:opacity-50',
        selected
          ? 'border-primary bg-primary-subtle text-primary'
          : 'border-border-strong bg-surface hover:bg-muted',
        className,
      )}
    >
      {selected ? <Check aria-hidden="true" strokeWidth={3} /> : icon}
      {children}
    </button>
  );
}
