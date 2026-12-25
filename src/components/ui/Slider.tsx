import { useId, type ComponentProps, type CSSProperties } from 'react';
import { cn } from './cn.ts';

export interface SliderProps extends Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'onChange' | 'min' | 'max' | 'step' | 'size'
> {
  label: string;
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Text shown next to the label and read by screen readers. */
  formatValue?: (value: number) => string;
  hideLabel?: boolean;
}

export function Slider({
  label,
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  formatValue,
  hideLabel,
  className,
  id,
  ...props
}: SliderProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const text = formatValue ? formatValue(value) : String(value);
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className={cn('flex items-baseline justify-between gap-2', hideLabel && 'sr-only')}>
        <label htmlFor={inputId} className="text-sm font-semibold">
          {label}
        </label>
        <output htmlFor={inputId} className="tabular text-sm text-muted-foreground">
          {text}
        </output>
      </div>
      <input
        {...props}
        id={inputId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={formatValue ? text : undefined}
        onChange={(event) => onValueChange(Number(event.target.value))}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        className="ui-range"
      />
    </div>
  );
}
