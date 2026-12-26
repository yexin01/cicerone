/** Which real place a stop is: asked from its card, from the map and from its details. */

import { useState } from 'react';
import { Button, Dialog, ExternalLink, Spinner, buttonClass, cn } from '../../components/ui/index.ts';
import { searchCentre, type Stop } from '../../lib/trip/selectors.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import { PlaceAutocomplete, type PlaceSelection } from './PlaceAutocomplete.tsx';
import { matchStop } from './planActions.ts';

export function FindPlaceDialog({
  tripId,
  trip,
  stop: { activity, dayNumber },
  onClose,
  onFound,
}: {
  tripId: string;
  trip: Itinerary;
  stop: Pick<Stop, 'activity' | 'dayNumber'>;
  onClose: () => void;
  onFound: () => void;
}) {
  const [text, setText] = useState(activity.title);
  const [position, setPosition] = useState<'looking' | 'none' | null>(null);
  const near = activity.coordinates ?? searchCentre(trip, dayNumber);

  const choose = (selection: PlaceSelection) => {
    setText(selection.name);
    // Some providers only give the position with the details: the box asks for them and reports again.
    if (!selection.ref || !selection.location) {
      setPosition(selection.resolving ? 'looking' : selection.ref ? 'none' : null);
      return;
    }
    if (matchStop(tripId, activity, selection)) onFound();
    onClose();
  };

  const searchUrl = activityMapsUrl(activity, trip);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Find “${activity.title}” on the map`}
      description="Pick the matching place. The stop keeps its name and time."
      footer={
        <>
          {searchUrl ? (
            <ExternalLink
              href={searchUrl}
              showHost={false}
              className={cn(buttonClass({ variant: 'ghost' }), 'no-underline')}
            >
              Search in Google Maps
            </ExternalLink>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      <div className="min-h-64">
        <PlaceAutocomplete
          kind="place"
          label="Search for the place"
          value={text}
          {...(near ? { near } : {})}
          onSelect={choose}
          matchOnly
          searchImmediately
        />
        <p role="status" className="mt-2 flex items-center gap-2 text-caption text-muted-foreground">
          {position === 'looking' ? (
            <>
              <Spinner size="sm" /> Looking up its position…
            </>
          ) : null}
        </p>
        {position === 'none' ? (
          <p role="alert" className="text-caption text-danger">
            Its position could not be found. Try again, or pick another place.
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
