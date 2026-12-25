import { RadioGroup } from '../../../components/ui/index.ts';
import { paceSettings } from '../../../../shared/personalization.ts';
import { INTEREST_OPTIONS } from '../../../../shared/profile.ts';
import type { Pace } from '../../../../shared/schemas.ts';
import { ChipGroup } from './ChipGroup.tsx';
import type { FormApi } from './formApi.ts';
import { ProfileMarker } from './ProfileMarker.tsx';

const PACE_OPTIONS = (['relaxed', 'balanced', 'packed'] as const).map((pace) => {
  const { label, maxActivitiesPerDay, dayStart } = paceSettings(pace);
  return { value: pace, label, description: `Up to ${maxActivitiesPerDay} stops a day, from ${dayStart}` };
});

export function Enjoy({ form }: { form: FormApi }) {
  const { value, override } = form;
  return (
    <>
      <ChipGroup
        legend="Interests"
        options={INTEREST_OPTIONS}
        selected={value.interests}
        onChange={(interests) => override('interests', interests)}
      >
        <ProfileMarker form={form} field="interests" name="interests" />
      </ChipGroup>
      <div className="flex flex-col gap-1.5">
        <RadioGroup<Pace>
          label="Pace"
          variant="cards"
          orientation="horizontal"
          options={PACE_OPTIONS}
          value={value.preferences.pace ?? 'balanced'}
          onValueChange={(pace) => override('pace', pace)}
          className="[&>div]:flex-col sm:[&>div]:flex-row"
        />
        <ProfileMarker form={form} field="pace" name="pace" />
      </div>
    </>
  );
}
