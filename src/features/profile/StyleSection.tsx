import { useId } from 'react';
import { AVOID_OPTIONS, INTEREST_OPTIONS } from '../../../shared/profile.ts';
import { paceSettings } from '../../../shared/personalization.ts';
import type { BudgetStyle, Pace, TravelMode } from '../../../shared/schemas.ts';
import {
  Button,
  Field,
  RadioGroup,
  SegmentedControl,
  Select,
  Textarea,
  ToggleChip,
} from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { BUDGET_OPTIONS, PACE_OPTIONS } from '../onboarding/index.ts';
import { saveProfile, useTextDraft } from './autosave.ts';
import { TRANSPORT_OPTIONS, timeOptions } from './options.ts';
import { ProfileSection } from './ProfileSection.tsx';
import { TagField } from './TagField.tsx';

const NOTES_MAX = 2000;

const some = <T,>(list: T[]): T[] | undefined => (list.length > 0 ? list : undefined);

/** "No preference" removes itself: the keyboard goes back to the choices it cleared. */
const focusChoices = (from: HTMLElement) =>
  from.closest('[data-choices]')?.querySelector<HTMLElement>('[role="radio"], [type="radio"]')?.focus();

export function StyleSection() {
  const profile = useProfileStore((s) => s.profile);
  const prefs = profile.preferences;
  const transportHint = useId();
  const notes = useTextDraft(prefs.notes, (text) =>
    saveProfile({ preferences: { notes: text.trim().slice(0, NOTES_MAX) || undefined } }),
  );
  const interestIds: ReadonlySet<string> = new Set(INTEREST_OPTIONS.map((o) => o.id));
  const avoidIds: ReadonlySet<string> = new Set(AVOID_OPTIONS.map((o) => o.id));
  const avoid = prefs.avoid ?? [];
  const known = avoid.filter((value) => avoidIds.has(value));
  const own = avoid.filter((value) => !avoidIds.has(value));
  const modes = prefs.transportModes ?? [];
  const pace = prefs.pace ? paceSettings(prefs.pace) : undefined;

  const toggleMode = (mode: TravelMode, on: boolean) =>
    saveProfile({
      preferences: { transportModes: some(on ? [...modes, mode] : modes.filter((m) => m !== mode)) },
    });

  return (
    <ProfileSection id="style" title="Travel style" description="What a good day looks like to you.">
      <div data-choices className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span aria-hidden="true" className="text-sm font-semibold">
            Pace
          </span>
          {prefs.pace ? (
            <Button
              variant="link"
              size="sm"
              onClick={(event) => {
                focusChoices(event.currentTarget);
                saveProfile({ preferences: { pace: undefined } });
              }}
            >
              No preference<span className="sr-only"> for pace</span>
            </Button>
          ) : null}
        </div>
        <SegmentedControl<Pace | ''>
          label="Pace"
          className="self-start"
          options={PACE_OPTIONS}
          value={prefs.pace ?? ''}
          onValueChange={(value) => saveProfile({ preferences: { pace: value || undefined } })}
        />
        <p className="text-caption text-muted-foreground">
          {pace
            ? `Up to ${pace.maxActivitiesPerDay} stops a day, about ${pace.dayStart} to ${pace.dayEnd}.`
            : 'Not set: plans use a balanced pace.'}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:max-w-md">
        <Field label="Day starts">
          <Select
            value={prefs.dayStart ?? ''}
            onValueChange={(value) => saveProfile({ preferences: { dayStart: value || undefined } })}
          >
            <option value="">Not set</option>
            {timeOptions('05:00', '13:00', prefs.dayStart).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Day ends">
          <Select
            value={prefs.dayEnd ?? ''}
            onValueChange={(value) => saveProfile({ preferences: { dayEnd: value || undefined } })}
          >
            <option value="">Not set</option>
            {timeOptions('17:00', '00:00', prefs.dayEnd).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div data-choices className="flex flex-col gap-1">
        <RadioGroup<BudgetStyle>
          label="Budget style"
          variant="cards"
          orientation="horizontal"
          options={BUDGET_OPTIONS}
          // "" matches no option: nothing is selected, and the group stays controlled
          value={prefs.budgetStyle ?? ('' as BudgetStyle)}
          onValueChange={(budgetStyle) => saveProfile({ preferences: { budgetStyle } })}
          className="[&_label]:basis-[45%]"
        />
        {prefs.budgetStyle ? (
          <Button
            variant="link"
            size="sm"
            className="self-start"
            onClick={(event) => {
              focusChoices(event.currentTarget);
              saveProfile({ preferences: { budgetStyle: undefined } });
            }}
          >
            No preference<span className="sr-only"> for budget</span>
          </Button>
        ) : null}
      </div>

      <fieldset className="min-w-0" aria-describedby={transportHint}>
        <legend className="mb-2 text-sm font-semibold">Ways to get around</legend>
        <div className="flex flex-wrap gap-2">
          {TRANSPORT_OPTIONS.map((option) => (
            <ToggleChip
              key={option.value}
              selected={modes.includes(option.value)}
              onSelectedChange={(on) => toggleMode(option.value, on)}
            >
              {option.label}
            </ToggleChip>
          ))}
        </div>
        <p id={transportHint} className="mt-1.5 text-caption text-muted-foreground">
          The one you pick first counts most.
        </p>
      </fieldset>

      <TagField
        label="Interests"
        options={INTEREST_OPTIONS}
        selected={profile.interests.filter((id) => interestIds.has(id))}
        custom={prefs.loves ?? []}
        onSelectedChange={(interests) =>
          saveProfile({
            // ids this version does not offer are kept
            interests: [...profile.interests.filter((id) => !interestIds.has(id)), ...interests],
          })
        }
        onCustomChange={(loves) => saveProfile({ preferences: { loves: some(loves) } })}
        addLabel="Add your own interest"
        placeholder="e.g. rooftop bars"
        hint="The planner reads up to 12 of your own."
      />

      <TagField
        label="Rather avoid"
        options={AVOID_OPTIONS}
        selected={known}
        custom={own}
        onSelectedChange={(selected) => saveProfile({ preferences: { avoid: some([...selected, ...own]) } })}
        onCustomChange={(custom) => saveProfile({ preferences: { avoid: some([...known, ...custom]) } })}
        addLabel="Add something to avoid"
        placeholder="e.g. guided tours"
        hint="With early mornings, days start at 10:00 or later; with late nights, they end by 21:30."
      />

      <Field
        label="Anything else, in your words"
        optional
        hint={`${notes.value.length} of ${NOTES_MAX} characters. The planner reads the first 400.`}
      >
        <Textarea
          autoGrow
          rows={3}
          maxLength={NOTES_MAX}
          placeholder="e.g. travelling with an older parent or a dog; no early trains"
          value={notes.value}
          onChange={(event) => notes.change(event.target.value)}
          onBlur={notes.blur}
        />
      </Field>
    </ProfileSection>
  );
}
