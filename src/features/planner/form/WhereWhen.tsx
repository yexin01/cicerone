import { DateInput, Field, SegmentedControl, Select, Stepper } from '../../../components/ui/index.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { formatMonth, formatStay, monthOf, upcomingMonths } from '../dates.ts';
import { addDays } from '../../../../shared/engine/time.ts';
import { MAX_TRIP_DAYS } from '../../../../shared/schemas.ts';
import { DestinationField } from './DestinationField.tsx';
import type { FormApi } from './formApi.ts';

export function WhereWhen({ form }: { form: FormApi }) {
  const { draft, value, today, errors, change } = form;
  const flexible = draft.dateMode === 'month';
  const months = upcomingMonths(today);
  if (draft.month && !months.includes(draft.month)) months.push(draft.month);
  months.sort();
  const stay = formatStay(value.startDate, draft.days);
  // each way of saying when starts from what the other one said
  const setMode = (dateMode: typeof draft.dateMode) => {
    if (dateMode === 'exact') {
      const theirs = draft.startDate && monthOf(draft.startDate) === draft.month;
      return change({ dateMode, ...(theirs ? {} : { startDate: value.startDate }) });
    }
    const theirs = draft.startDate >= today ? monthOf(draft.startDate) : draft.month;
    return change({ dateMode, month: theirs || monthOf(addDays(today, 30)) });
  };

  return (
    <>
      <div data-field="destination">
        <DestinationField form={form} />
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-semibold" aria-hidden="true">
            Dates
          </p>
          <SegmentedControl
            label="Dates"
            className="self-start"
            value={draft.dateMode}
            onValueChange={setMode}
            options={[
              { value: 'exact', label: 'Exact dates' },
              { value: 'month', label: 'A rough month' },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-start gap-4">
          <div data-field="startDate" className="min-w-[min(11rem,100%)] flex-1">
            {flexible ? (
              <Field label="Month" error={errors.month}>
                <Select
                  value={draft.month}
                  onValueChange={(month) => change({ month })}
                  options={months.map((month) => ({ value: month, label: formatMonth(month) }))}
                />
              </Field>
            ) : (
              <Field label="Start date" error={errors.startDate}>
                <DateInput value={value.startDate} onValueChange={(startDate) => change({ startDate })} />
              </Field>
            )}
          </div>
          <div data-field="durationDays">
            <Stepper
              label="Days"
              min={1}
              max={MAX_TRIP_DAYS}
              value={draft.days}
              onValueChange={(days) => change({ days })}
            />
          </div>
        </div>
        {stay ? (
          <p className="text-sm text-muted-foreground">
            {flexible ? 'We will plan ' : ''}
            <span className="font-semibold text-foreground">{stay}</span> · {countLabel(draft.days, 'day')}
            {flexible ? '. Choose exact dates if they matter.' : ''}
          </p>
        ) : null}
      </div>
    </>
  );
}
