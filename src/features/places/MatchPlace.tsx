/** For a stop that is not tied to a real place, or may be tied to the wrong one: pick the right one. */

import { useState } from 'react';
import { Button, Callout } from '../../components/ui/index.ts';
import { hydrateTrip } from '../../lib/trip/hydrate.ts';
import { locatedStops } from '../../lib/trip/selectors.ts';
import type { Stop } from '../../lib/trip/selectors.ts';
import { centroid } from '../../../shared/engine/geo.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { PlaceAutocomplete, type PlaceSelection } from './PlaceAutocomplete.tsx';
import { editWithUndo } from './planActions.ts';

export function MatchPlace({
  tripId,
  trip,
  stop,
  ambiguous,
  onMatched,
}: {
  tripId: string;
  trip: Itinerary;
  stop: Stop;
  ambiguous: boolean;
  onMatched: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState(stop.activity.title);
  const near =
    stop.activity.coordinates ??
    centroid(locatedStops(trip, stop.dayNumber).flatMap((s) => s.activity.coordinates ?? [])) ??
    trip.center;

  const choose = (selection: PlaceSelection) => {
    setText(selection.name);
    const { ref, location, resolving } = selection;
    if (!ref || resolving) return;
    const applied = editWithUndo(
      tripId,
      [
        {
          op: 'update_activity',
          activityId: stop.activity.id,
          patch: {
            // A Google name is not stored: the id is enough to read it again.
            place: {
              provider: ref.provider,
              id: ref.id,
              ...(ref.provider === 'google' ? {} : { name: selection.name }),
            },
            ...(location ? { coordinates: location } : {}),
          },
        },
      ],
      { label: `Match ${stop.activity.title} to a place`, done: 'Place matched' },
    );
    if (!applied) return;
    // Without a position, checking the trip again will find one.
    if (!location) void hydrateTrip(tripId);
    onMatched();
  };

  if (searching) {
    return (
      <PlaceAutocomplete
        kind="place"
        label="Find the right place"
        value={text}
        {...(near ? { near } : {})}
        onSelect={choose}
        matchOnly
        searchImmediately
      />
    );
  }
  return (
    <Callout
      tone="warning"
      title={ambiguous ? 'This may not be the right place' : 'We could not match this to a real place'}
      action={
        <Button size="sm" variant="outline" onClick={() => setSearching(true)}>
          {ambiguous ? 'Pick another place' : 'Find the right place'}
        </Button>
      }
    >
      {ambiguous
        ? 'More than one place fits this name. Check the details, or pick the one you mean.'
        : 'Opening hours and details are missing until you pick it.'}
    </Callout>
  );
}
