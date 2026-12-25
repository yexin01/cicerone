import { Field, Input, Select } from '../../../components/ui/index.ts';
import { paceSettings } from '../../../../shared/personalization.ts';
import { AVOID_OPTIONS, DIETARY_OPTIONS } from '../../../../shared/profile.ts';
import type { Mobility, TravelMode } from '../../../../shared/schemas.ts';
import { MOBILITY_OPTIONS, MODE_OPTIONS } from '../options.ts';
import { ChipGroup } from './ChipGroup.tsx';
import type { FormApi } from './formApi.ts';
import { ProfileMarker } from './ProfileMarker.tsx';

export function DailyNeeds({ form }: { form: FormApi }) {
  const { value, profile, errors, override } = form;
  const { preferences } = value;
  const usual = paceSettings(preferences.pace);
  /** A time equal to what the pace gives anyway is not a change. */
  const time = (field: 'dayStart' | 'dayEnd', next: string) =>
    override(field, !next || (!profile.preferences[field] && next === usual[field]) ? undefined : next);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-4">
        <div className="flex min-w-32 flex-1 flex-col gap-1.5">
          <Field label="Days start">
            <Input type="time" value={value.dayStart} onChange={(e) => time('dayStart', e.target.value)} />
          </Field>
          <ProfileMarker form={form} field="dayStart" name="day start" />
        </div>
        <div className="flex min-w-32 flex-1 flex-col gap-1.5">
          <Field label="Days end" error={errors.dayEnd}>
            <Input type="time" value={value.dayEnd} onChange={(e) => time('dayEnd', e.target.value)} />
          </Field>
          <ProfileMarker form={form} field="dayEnd" name="day end" />
        </div>
      </div>
      <ChipGroup
        legend="Getting around"
        options={MODE_OPTIONS}
        selected={preferences.transportModes ?? []}
        onChange={(modes) => override('transportModes', modes as TravelMode[])}
      >
        <ProfileMarker form={form} field="transportModes" name="getting around" />
      </ChipGroup>
      <div className="flex flex-col gap-1.5">
        <Field label="Mobility">
          <Select
            value={preferences.mobility ?? 'none'}
            onValueChange={(mobility) => override('mobility', mobility as Mobility)}
            options={MOBILITY_OPTIONS}
          />
        </Field>
        <ProfileMarker form={form} field="mobility" name="mobility" />
      </div>
      <ChipGroup
        legend="Dietary needs"
        options={DIETARY_OPTIONS}
        selected={preferences.dietary ?? []}
        onChange={(dietary) => override('dietary', dietary)}
      >
        <ProfileMarker form={form} field="dietary" name="dietary needs" />
      </ChipGroup>
      <ChipGroup
        legend="Rather avoid"
        options={AVOID_OPTIONS}
        selected={preferences.avoid ?? []}
        onChange={(avoid) => override('avoid', avoid)}
      >
        <ProfileMarker form={form} field="avoid" name="things to avoid" />
      </ChipGroup>
    </div>
  );
}
