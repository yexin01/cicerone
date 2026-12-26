import { useState, type ChangeEvent, type FocusEvent } from 'react';

/**
 * The value of a native date or time field, which is typed in parts. Such a field says "" when it is
 * empty and also while a part is missing ("06/–/2026"), and writing anything back at that moment
 * throws away what has been typed. So only whole values and a real clearing are reported; until then
 * the field is left alone.
 */
export function useNativeText(value: string, onValueChange: (value: string) => void, whole: RegExp) {
  const [draft, setDraft] = useState({ for: value, text: value });
  // a new value from outside replaces whatever was being typed
  if (draft.for !== value) setDraft({ for: value, text: value });
  return {
    value: draft.text,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const { value: text, validity } = event.target;
      const complete = text === '' ? !validity.badInput : whole.test(text);
      setDraft({ for: complete ? text : value, text });
      if (complete && text !== value) onValueChange(text);
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      const { value: text, validity } = event.target;
      // a part is still missing: it stays on screen, so that it can be completed
      if (validity.badInput) return;
      // emptied part by part, which is not reported as a change
      if (text === '' && value !== '') onValueChange('');
      else setDraft({ for: value, text: value });
    },
  };
}
