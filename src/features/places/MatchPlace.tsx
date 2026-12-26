/** For a stop that is not tied to a real place, or may be tied to the wrong one: pick the right one. */

import { useState } from 'react';
import { Button, Callout } from '../../components/ui/index.ts';
import { hydrateTrip } from '../../lib/trip/hydrate.ts';
import { searchCentre, type Stop } from '../../lib/trip/selectors.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { PlaceAutocomplete, type PlaceSelection } from './PlaceAutocomplete.tsx';
import { matchStop } from './planActions.ts';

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
  const near = stop.activity.coordinates ?? searchCentre(trip, stop.dayNumber);

  const choose = (selection: PlaceSelection) => {
    setText(selection.name);
    if (selection.resolving || !matchStop(tripId, stop.activity, selection)) return;
    // Without a position, checking the trip again will find one.
    if (!selection.location) void hydrateTrip(tripId);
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
