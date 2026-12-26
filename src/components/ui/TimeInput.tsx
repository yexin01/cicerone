import { Input, type InputProps } from './Input.tsx';
import { useNativeText } from './nativeText.ts';

export interface TimeInputProps extends Omit<
  InputProps,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'
> {
  /** `HH:MM`, or "" when empty. */
  value: string;
  onValueChange: (value: string) => void;
}

const COMPLETE = /^\d{2}:\d{2}$/;

/** The native time field, speaking plain `HH:MM` strings. */
export function TimeInput({ value, onValueChange, ...props }: TimeInputProps) {
  return <Input {...props} type="time" {...useNativeText(value, onValueChange, COMPLETE)} />;
}
