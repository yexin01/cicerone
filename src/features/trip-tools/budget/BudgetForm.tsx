/** The total budget and the currency the trip is priced in. */

import { useRef, useState, type FormEvent } from 'react';
import { editWithUndo } from '../../../components/trip/undo.ts';
import { Button, Field, Input, Select } from '../../../components/ui/index.ts';
import { parseLocalizedNumber } from '../../../../shared/currency.ts';

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK'];

export function BudgetForm({
  tripId,
  amount,
  currency,
}: {
  tripId: string;
  amount: number;
  currency: string;
}) {
  const [text, setText] = useState(amount > 0 ? String(amount) : '');
  const [chosen, setChosen] = useState(currency);
  const input = useRef<HTMLInputElement>(null);
  // The fields follow the trip when it changes underneath them (an undo, another tab).
  const [shown, setShown] = useState({ amount, currency });
  if (shown.amount !== amount || shown.currency !== currency) {
    setShown({ amount, currency });
    setText(amount > 0 ? String(amount) : '');
    setChosen(currency);
  }
  // An empty field means no budget.
  const value = text.trim() === '' ? 0 : parseLocalizedNumber(text);
  const changed = (value !== null && value !== amount) || chosen !== currency;
  const options = (CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]).map((code) => ({
    value: code,
    label: code,
  }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value === null || !changed) return;
    // The save button goes quiet once there is nothing left to save, so the focus leaves it first.
    input.current?.focus();
    editWithUndo(
      tripId,
      [
        {
          op: 'update_trip',
          patch: {
            ...(value === amount ? {} : { totalBudget: value }),
            ...(chosen === currency ? {} : { currency: chosen }),
          },
        },
      ],
      { label: 'Change budget', title: 'Budget saved' },
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2">
        <Field
          label={`Trip budget (${chosen})`}
          className="min-w-32 flex-1"
          error={value === null ? 'Enter a number, such as 1500.' : undefined}
        >
          <Input
            ref={input}
            inputMode="decimal"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <Field label="Currency" className="w-24">
          <Select options={options} value={chosen} onValueChange={setChosen} />
        </Field>
      </div>
      {chosen === currency ? null : (
        <p className="text-caption text-warning">
          Amounts are not converted: every price and the budget keep their numbers and are read as {chosen}.
        </p>
      )}
      <Button type="submit" variant="outline" className="self-start" disabled={value === null || !changed}>
        Save budget
      </Button>
    </form>
  );
}
