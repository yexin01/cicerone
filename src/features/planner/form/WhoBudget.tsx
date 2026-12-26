import { CurrencySelect, Field, Input, Select, Stepper } from '../../../components/ui/index.ts';
import { chooseTravelers, type Overrides } from '../model.ts';
import { COMPANION_OPTIONS, STYLE_OPTIONS } from '../options.ts';
import type { FormApi } from './formApi.ts';
import { ProfileMarker } from './ProfileMarker.tsx';

export function WhoBudget({ form }: { form: FormApi }) {
  const { draft, value, errors, change, override } = form;
  const { preferences } = value;
  const ages = draft.overrides.kidsAges ?? preferences.kidsAges?.join(', ') ?? '';

  return (
    <>
      <div className="flex flex-wrap items-start gap-4">
        <div data-field="travelers">
          <Stepper
            label="Travelers"
            min={1}
            max={50}
            value={value.travelers}
            onValueChange={(travelers) => change(chooseTravelers(draft, travelers))}
          />
        </div>
        <div className="flex min-w-[min(11rem,100%)] flex-1 flex-col gap-1.5">
          <Field label="Who is going">
            <Select
              value={preferences.companions ?? ''}
              onValueChange={(companions) => override('companions', companions as Overrides['companions'])}
              options={COMPANION_OPTIONS}
            />
          </Field>
          <ProfileMarker form={form} field="companions" name="who is going" />
        </div>
      </div>
      {preferences.companions === 'family' ? (
        <div className="flex flex-col gap-1.5">
          <Field
            label="Children’s ages"
            optional
            hint="Separated by commas, e.g. 4, 9."
            error={errors.kidsAges}
          >
            {/* no number keyboard: the one of an iPhone has no comma and no space */}
            <Input value={ages} onChange={(event) => override('kidsAges', event.target.value)} />
          </Field>
          <ProfileMarker form={form} field="kidsAges" name="children’s ages" />
        </div>
      ) : null}
      <div className="flex items-start gap-3">
        <Field
          label="Budget for everyone"
          hint="For food, sights and getting around, not flights or your stay. Leave empty and Cicerone suggests one."
          error={errors.budget}
          className="flex-1"
        >
          <Input
            inputMode="decimal"
            maxLength={20}
            placeholder="Let Cicerone suggest"
            value={draft.budget}
            onChange={(event) => change({ budget: event.target.value })}
          />
        </Field>
        <Field label="Currency" className="w-28 shrink-0">
          <CurrencySelect value={value.currency} onValueChange={(currency) => change({ currency })} />
        </Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <Field label="Travel style">
          <Select
            value={preferences.budgetStyle ?? ''}
            onValueChange={(style) =>
              override('budgetStyle', style as (typeof STYLE_OPTIONS)[number]['value'])
            }
            options={STYLE_OPTIONS}
          />
        </Field>
        <ProfileMarker form={form} field="budgetStyle" name="travel style" />
      </div>
    </>
  );
}
