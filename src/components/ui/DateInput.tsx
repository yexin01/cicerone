import { useState } from 'react';
import { Input, type InputProps } from './Input.tsx';

export interface DateInputProps extends Omit<InputProps, 'type' | 'value' | 'defaultValue' | 'onChange'> {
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
export function DateInput({ value, onValueChange, onBlur, ...props }: DateInputProps) {
  const [draft, setDraft] = useState({ for: value, text: value });
  // a new value from outside replaces whatever was being typed
  if (draft.for !== value) setDraft({ for: value, text: value });
  return (
    <Input
      {...props}
      type="date"
      value={draft.text}
      onChange={(event) => {
        const text = event.target.value;
        const complete = text === '' || COMPLETE.test(text);
        setDraft({ for: complete ? text : value, text });
        if (complete && text !== value) onValueChange(text);
      }}
      onBlur={(event) => {
        setDraft({ for: value, text: value });
        onBlur?.(event);
      }}
    />
  );
}
