/** For a stop that is not tied to a real place, or may be tied to the wrong one: pick the right one. */

import { useState } from 'react';
import { Button, Callout } from '../../components/ui/index.ts';
import type { Stop } from '../../lib/trip/selectors.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { FindPlaceDialog } from './FindPlaceDialog.tsx';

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
  const [finding, setFinding] = useState(false);
  return (
    <>
      <Callout
        tone="warning"
        title={ambiguous ? 'This may not be the right place' : 'We could not match this to a real place'}
        action={
          <Button size="sm" variant="outline" onClick={() => setFinding(true)}>
            {ambiguous ? 'Pick the right place' : 'Find the right place'}
          </Button>
        }
      >
        {ambiguous
          ? 'More than one place fits this name. Check the details, or pick the one you mean.'
          : 'Opening hours and details are missing until you pick it.'}
      </Callout>
      {finding ? (
        <FindPlaceDialog
          tripId={tripId}
          trip={trip}
          stop={stop}
          onFound={onMatched}
          onClose={() => setFinding(false)}
        />
      ) : null}
    </>
  );
}
