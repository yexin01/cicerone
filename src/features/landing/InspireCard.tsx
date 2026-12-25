/** Way two: say what you are after and get destinations to choose from. */

import { Compass } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Card, Field, Input, Select, ToggleChip } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { formatDate, todayInTimeZone } from '../../../shared/engine/time.ts';
import { parseAmount } from '../planner/amount.ts';
import { upcomingMonths } from '../planner/dates.ts';
import { useInspireStore } from './inspireStore.ts';
import { usePlanningProblem } from './useCanPlan.ts';

const VIBES = ['Food and wine', 'Sea and sun', 'Art and history', 'Nature', 'City buzz', 'Slow and quiet'];
const LENGTHS = [2, 3, 4, 5, 7, 10, 14];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK'];

export function InspireCard({ onAsked }: { onAsked: () => void }) {
  const profile = useProfileStore((s) => s.profile);
  const { form, setForm, ask } = useInspireStore();
  const [badBudget, setBadBudget] = useState(false);
  const problem = usePlanningProblem();
  const currency = form.currency ?? (profile.homeCurrency || 'EUR');
  const currencies = CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES];

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = form.budget.trim() ? parseAmount(form.budget) : null;
    if (form.budget.trim() && amount === null) {
      setBadBudget(true);
      event.currentTarget.querySelector<HTMLInputElement>('[data-budget]')?.focus();
      return;
    }
    if (problem) return;
    ask({
      form,
      request: {
        ...(form.vibes.length > 0 ? { vibe: form.vibes.join(', ') } : {}),
        ...(form.month ? { when: form.month } : {}),
        durationDays: form.days,
        ...(amount === null ? {} : { budgetAmount: amount, currency }),
        ...(profile.homeCity ? { origin: profile.homeCity } : {}),
        ...(profile.interests.length > 0 ? { interests: profile.interests.slice(0, 20) } : {}),
        profile,
      },
    });
    onAsked();
  };

  return (
    <Card as="section" aria-labelledby="inspire-title" className="flex flex-col gap-3 p-5">
      <h2 id="inspire-title" className="flex items-center gap-2 text-subheading">
        <Compass aria-hidden="true" className="size-4 text-primary" />
        Get inspired
      </h2>
      <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-3">
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-semibold">What are you after?</legend>
          <div className="flex flex-wrap gap-1.5">
            {VIBES.map((vibe) => (
              <ToggleChip
                key={vibe}
                selected={form.vibes.includes(vibe)}
                onSelectedChange={(on) =>
                  setForm({ vibes: on ? [...form.vibes, vibe] : form.vibes.filter((v) => v !== vibe) })
                }
              >
                {vibe}
              </ToggleChip>
            ))}
          </div>
        </fieldset>
        <div className="flex gap-2">
          <Field label="When" className="flex-1">
            <Select
              value={form.month}
              onValueChange={(month) => setForm({ month })}
              options={[
                { value: '', label: 'Any time' },
                ...upcomingMonths(todayInTimeZone()).map((month) => ({
                  value: month,
                  label: formatDate(`${month}-01`, undefined, { month: 'short', year: 'numeric' }),
                })),
              ]}
            />
          </Field>
          <Field label="How long" className="flex-1">
            <Select
              value={String(form.days)}
              onValueChange={(days) => setForm({ days: Number(days) })}
              options={LENGTHS.map((days) => ({ value: String(days), label: countLabel(days, 'day') }))}
            />
          </Field>
        </div>
        <div className="flex items-start gap-2">
          <Field
            label="Budget"
            optional
            error={badBudget ? 'Enter just the number.' : undefined}
            className="flex-1"
          >
            <Input
              data-budget=""
              inputMode="decimal"
              maxLength={20}
              placeholder="For everyone"
              value={form.budget}
              onChange={(event) => {
                setBadBudget(false);
                setForm({ budget: event.target.value });
              }}
            />
          </Field>
          <Field label="Currency" className="w-24 shrink-0">
            <Select
              value={currency}
              onValueChange={(next) => setForm({ currency: next })}
              options={currencies.map((code) => ({ value: code, label: code }))}
            />
          </Field>
        </div>
        <Button type="submit" variant="outline" className="mt-auto self-start" disabled={problem !== null}>
          Show me ideas
        </Button>
      </form>
    </Card>
  );
}
