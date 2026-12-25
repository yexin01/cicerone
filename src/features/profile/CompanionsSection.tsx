import { useRef, useState, type FormEvent } from 'react';
import type { Companions } from '../../../shared/schemas.ts';
import { Button, Chip, Field, Select } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { saveProfile } from './autosave.ts';
import { COMPANION_OPTIONS } from './options.ts';
import { ProfileSection } from './ProfileSection.tsx';

const AGES = Array.from({ length: 18 }, (_, age) => age);
const MAX_CHILDREN = 10;
const ageLabel = (age: number) => (age === 0 ? 'under 1' : String(age));

export function CompanionsSection() {
  const { companions, kidsAges = [] } = useProfileStore((s) => s.profile.preferences);
  const [age, setAge] = useState('');
  const children = useRef<HTMLFieldSetElement>(null);

  const saveAges = (ages: number[]) =>
    saveProfile({ preferences: { kidsAges: ages.length > 0 ? ages : undefined } });
  const addChild = (event: FormEvent) => {
    event.preventDefault();
    if (age === '') return;
    saveAges([...kidsAges, Number(age)].sort((a, b) => a - b));
    setAge('');
  };

  return (
    <ProfileSection
      id="companions"
      title="Companions"
      description="Who usually comes along. Each trip can say otherwise."
    >
      <Field label="I usually travel" className="max-w-xs">
        <Select
          value={companions ?? ''}
          onValueChange={(value) =>
            saveProfile({
              preferences: { companions: (value || undefined) as Companions | undefined },
            })
          }
        >
          <option value="">Not set</option>
          {COMPANION_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>

      <fieldset ref={children} tabIndex={-1} className="min-w-0 outline-hidden">
        <legend className="mb-2 text-sm font-semibold">Children</legend>
        {kidsAges.length > 0 ? (
          <ul className="mb-2.5 flex flex-wrap gap-2">
            {kidsAges.map((value, index) => (
              // two children can be the same age, so the position is part of the key
              <li key={`${value}-${index}`}>
                <Chip
                  removeLabel={`Remove child aged ${ageLabel(value)}`}
                  onRemove={() => {
                    saveAges(kidsAges.toSpliced(index, 1));
                    children.current?.focus();
                  }}
                >
                  Age {ageLabel(value)}
                </Chip>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-2.5 text-sm text-muted-foreground">No children added.</p>
        )}
        {kidsAges.length < MAX_CHILDREN ? (
          <form className="flex max-w-xs gap-2" onSubmit={addChild}>
            <Select aria-label="Child’s age" value={age} onValueChange={setAge}>
              <option value="">Child’s age</option>
              {AGES.map((value) => (
                <option key={value} value={value}>
                  {ageLabel(value)}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="outline" disabled={age === ''}>
              Add child
            </Button>
          </form>
        ) : null}
      </fieldset>
    </ProfileSection>
  );
}
