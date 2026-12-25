import { ChevronDown } from 'lucide-react';
import type { ChangeEvent, ComponentProps } from 'react';
import { cn } from './cn.ts';
import { controlClass, useFieldControl } from './fieldContext.ts';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<ComponentProps<'select'>, 'size'> {
  /** Or pass `<option>` / `<optgroup>` children. */
  options?: readonly SelectOption[];
  /** First, unselectable entry shown while the value is "". */
  placeholder?: string;
  onValueChange?: (value: string) => void;
  size?: 'md' | 'lg';
  wrapperClassName?: string;
}

/** The native select: the platform's own picker is the best one on phones. */
export function Select({
  options,
  placeholder,
  onValueChange,
  onChange,
  size = 'md',
  className,
  wrapperClassName,
  children,
  ...props
}: SelectProps) {
  const control = useFieldControl(props);
  return (
    <div className={cn('relative flex w-full min-w-0 items-center', wrapperClassName)}>
      <select
        {...control}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          onChange?.(event);
          onValueChange?.(event.target.value);
        }}
        className={cn(
          controlClass,
          'appearance-none pr-9 pl-3',
          size === 'lg' ? 'h-12' : 'h-10 pointer-coarse:h-11',
          className,
        )}
      >
        {placeholder !== undefined ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options?.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-3 size-4 text-muted-foreground"
      />
    </div>
  );
}
