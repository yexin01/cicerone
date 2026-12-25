import { DIETARY_OPTIONS } from '../../../shared/profile.ts';
import type { Mobility } from '../../../shared/schemas.ts';
import { Field, RadioGroup, Select } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { MOBILITY_OPTIONS } from '../onboarding/index.ts';
import { saveProfile } from './autosave.ts';
import { ProfileSection } from './ProfileSection.tsx';
import { TagField } from './TagField.tsx';

const WALKS = [5, 10, 15, 20, 30, 45, 60];

export function NeedsSection() {
  const prefs = useProfileStore((s) => s.profile.preferences);
  const ids: ReadonlySet<string> = new Set(DIETARY_OPTIONS.map((o) => o.id));
  const dietary = prefs.dietary ?? [];
  const known = dietary.filter((value) => ids.has(value));
  const own = dietary.filter((value) => !ids.has(value));
  const saveDietary = (list: string[]) =>
    saveProfile({ preferences: { dietary: list.length > 0 ? list : undefined } });
  const walks =
    prefs.maxWalkMinutes && !WALKS.includes(prefs.maxWalkMinutes)
      ? [...WALKS, prefs.maxWalkMinutes].sort((a, b) => a - b)
      : WALKS;

  return (
    <ProfileSection
      id="needs"
      title="Needs"
      description="Treated as must-haves when planning. Check with each place too, above all for allergies and step-free access."
    >
      <TagField
        label="Food"
        options={DIETARY_OPTIONS}
        selected={known}
        custom={own}
        onSelectedChange={(selected) => saveDietary([...selected, ...own])}
        onCustomChange={(custom) => saveDietary([...known, ...custom])}
        addLabel="Add another food need"
        placeholder="e.g. no shellfish"
        maxLength={40}
      />
      <RadioGroup<Mobility>
        label="Mobility and access"
        variant="cards"
        orientation="horizontal"
        options={MOBILITY_OPTIONS}
        value={prefs.mobility ?? 'none'}
        onValueChange={(mobility) =>
          saveProfile({ preferences: { mobility: mobility === 'none' ? undefined : mobility } })
        }
        className="[&_label]:basis-full sm:[&_label]:basis-[45%]"
      />
      <Field label="Longest walk between two stops" className="max-w-xs">
        <Select
          value={prefs.maxWalkMinutes ? String(prefs.maxWalkMinutes) : ''}
          onValueChange={(value) =>
            saveProfile({ preferences: { maxWalkMinutes: value ? Number(value) : undefined } })
          }
        >
          <option value="">No limit</option>
          {walks.map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes} minutes
            </option>
          ))}
        </Select>
      </Field>
    </ProfileSection>
  );
}
