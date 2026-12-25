import { Input, type InputProps } from './Input.tsx';
import { useNativeText } from './nativeText.ts';

export interface DateInputProps extends Omit<
  InputProps,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'
> {
  /** `YYYY-MM-DD`, or "" when empty. */
  value: string;
  onValueChange: (value: string) => void;
  /** `YYYY-MM-DD` */
  min?: string;
  max?: string;
}

// While a year is being typed browsers report 0002, 0020, 0202...; wait for a real one.
const COMPLETE = /^[1-9]\d{3}-\d{2}-\d{2}$/;

/** The native date field, speaking plain `YYYY-MM-DD` strings (no `Date`, no time zones). */
export function DateInput({ value, onValueChange, ...props }: DateInputProps) {
  return <Input {...props} type="date" {...useNativeText(value, onValueChange, COMPLETE)} />;
}
