import { Checkbox, Field, Textarea } from '../../../components/ui/index.ts';
import { MAX_MUST_SEES, mustSees } from '../model.ts';
import { MAX_PLACES_PER_PLAN, sortForDestination, type SavedPlace } from '../savedPlaces.ts';
import type { FormApi } from './formApi.ts';
import { StayFields } from './StayFields.tsx';

export function Stay({ form }: { form: FormApi }) {
  const { draft, change } = form;
  const { stay, destination } = draft;
  return (
    <div className="flex flex-col gap-3">
      <Checkbox
        label="Not booked yet"
        checked={!stay.booked}
        onCheckedChange={(on) => change({ stay: { ...stay, booked: !on } })}
      />
      {stay.booked ? (
        <StayFields stay={stay} near={destination.location} onChange={(next) => change({ stay: next })} />
      ) : (
        <p className="text-caption text-muted-foreground">You can add it to the trip once you have booked.</p>
      )}
    </div>
  );
}

export function MustSees({ form, saved }: { form: FormApi; saved: SavedPlace[] }) {
  const { draft, errors, change } = form;
  const places = sortForDestination(saved, draft.destination);
  const chosen = places.filter((place) => draft.savedPlaces.includes(place.key)).length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Field
          label="Must-sees"
          optional
          hint="Separate them with commas or new lines."
          error={errors.mustSee}
        >
          <Textarea
            rows={3}
            value={draft.mustSee}
            onChange={(event) => change({ mustSee: event.target.value })}
          />
        </Field>
        <p role="status" className="text-caption font-medium">
          {mustSees(draft.mustSee).length > MAX_MUST_SEES
            ? `One plan takes up to ${MAX_MUST_SEES} must-sees. The first ${MAX_MUST_SEES} on your list are used.`
            : ''}
        </p>
      </div>
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">Saved places to include</legend>
        {places.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            Nothing saved yet. Places you keep for later or save to a trip show up here.
          </p>
        ) : (
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto p-0.5">
            {places.map((place) => (
              <li key={place.key}>
                <Checkbox
                  label={place.name}
                  description={[place.city, place.where].filter(Boolean).join(' · ')}
                  checked={draft.savedPlaces.includes(place.key)}
                  onCheckedChange={(on) =>
                    change({
                      savedPlaces: on
                        ? [...draft.savedPlaces, place.key]
                        : draft.savedPlaces.filter((key) => key !== place.key),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        )}
        <p role="status" className="text-caption font-medium">
          {chosen > MAX_PLACES_PER_PLAN
            ? `One plan works with up to ${MAX_PLACES_PER_PLAN} saved places. Choose the ones that matter most.`
            : ''}
        </p>
      </fieldset>
    </div>
  );
}

export function Notes({ form }: { form: FormApi }) {
  const { draft, errors, change } = form;
  return (
    <Field
      label="Notes for the planner"
      hint="An anniversary, a slow first morning, a friend to visit."
      error={errors.notes}
    >
      <Textarea rows={3} value={draft.notes} onChange={(event) => change({ notes: event.target.value })} />
    </Field>
  );
}
