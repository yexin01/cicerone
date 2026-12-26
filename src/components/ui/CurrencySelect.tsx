import { CURRENCY_CODES } from '../../../shared/currency.ts';
import { Select, type SelectProps } from './Select.tsx';

const USUAL = [
  ...['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'CNY', 'INR', 'BRL'],
  ...['SEK', 'NOK', 'DKK', 'PLN', 'CZK'],
];
const OTHERS = CURRENCY_CODES.filter((code) => !USUAL.includes(code));

let names: Intl.DisplayNames | undefined;
function withName(code: string): string {
  try {
    names ??= new Intl.DisplayNames(['en'], { type: 'currency' });
    const name = names.of(code);
    return name && name !== code ? `${code} · ${name}` : code;
  } catch {
    return code;
  }
}

export interface CurrencySelectProps extends Omit<SelectProps, 'options' | 'placeholder' | 'value'> {
  value: string;
  /** Say what each currency is called, where there is room for it. */
  names?: boolean;
}

/** Every currency, the usual ones first. `children` come before them: "Not set". */
export function CurrencySelect({ value, names: named = false, children, ...props }: CurrencySelectProps) {
  const stored = value && !USUAL.includes(value) && !OTHERS.includes(value) ? [value] : [];
  const options = (codes: readonly string[]) =>
    codes.map((code) => (
      <option key={code} value={code}>
        {named ? withName(code) : code}
      </option>
    ));
  return (
    <Select value={value} {...props}>
      {children}
      <optgroup label="Common">{options([...stored, ...USUAL])}</optgroup>
      <optgroup label="All currencies">{options(OTHERS)}</optgroup>
    </Select>
  );
}
