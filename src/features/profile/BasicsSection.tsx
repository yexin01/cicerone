import { useId, type FocusEvent } from 'react';
import { Field, Input, SegmentedControl, Select } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { PlaceAutocomplete, type PlaceSelection } from '../places/index.ts';
import { saveProfile, useTextDraft } from './autosave.ts';
import { currencyOptions, languageOptions } from './options.ts';
import { ProfileSection } from './ProfileSection.tsx';

export function BasicsSection() {
  const profile = useProfileStore((s) => s.profile);
  const unitsLabel = useId();
  const name = useTextDraft(profile.displayName, (text) =>
    saveProfile({ displayName: text.trim().slice(0, 80) || undefined }),
  );
  const city = useTextDraft(profile.homeCity, (text) =>
    saveProfile({ homeCity: text.trim().slice(0, 120) || undefined }),
  );
  const airport = useTextDraft(profile.homeAirport, (text) =>
    saveProfile({ homeAirport: text.trim().slice(0, 80) || undefined }),
  );
  const currencies = currencyOptions(profile.homeCurrency);
  const { language } = profile.preferences;

  const pickCity = (selection: PlaceSelection) => {
    city.change(selection.name);
    // a chosen suggestion is meant as it is; typed text waits until the typing stops
    if (selection.ref) city.flush();
  };
  const leaveCity = (event: FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget)) city.blur();
  };

  return (
    <ProfileSection id="basics" title="Basics" description="Where you start from, and how to talk to you.">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name" optional>
          <Input
            autoComplete="name"
            maxLength={80}
            value={name.value}
            onChange={(event) => name.change(event.target.value)}
            onBlur={name.blur}
          />
        </Field>
        <div onBlur={leaveCity}>
          <PlaceAutocomplete
            kind="destination"
            label="Home city"
            placeholder="Where trips start"
            value={city.value}
            onSelect={pickCity}
          />
        </div>
        <Field label="Home airport" optional hint="A name or a three-letter code">
          <Input
            maxLength={80}
            value={airport.value}
            onChange={(event) => airport.change(event.target.value)}
            onBlur={airport.blur}
          />
        </Field>
        <Field label="Home currency" hint="Budgets and ideas use it">
          <Select
            value={profile.homeCurrency ?? ''}
            onValueChange={(homeCurrency) => saveProfile({ homeCurrency: homeCurrency || undefined })}
          >
            <option value="">Not set</option>
            <optgroup label="Common">
              {currencies.common.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="All currencies">
              {currencies.rest.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <Field label="Language" hint="Plans and answers are written in it">
          <Select
            value={language ?? ''}
            onValueChange={(value) => saveProfile({ preferences: { language: value || undefined } })}
          >
            <option value="">Not set</option>
            {languageOptions(language).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-col items-start gap-1.5">
          <span id={unitsLabel} aria-hidden="true" className="text-sm font-semibold">
            Distances
          </span>
          <SegmentedControl
            label="Distances"
            options={[
              { value: 'metric', label: 'Kilometres' },
              { value: 'imperial', label: 'Miles' },
            ]}
            value={profile.units}
            onValueChange={(units) => saveProfile({ units })}
          />
        </div>
      </div>
    </ProfileSection>
  );
}
