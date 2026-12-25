/** Matching a stop without a position to a real place. */

import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, ExternalLink, Spinner, buttonClass, cn } from '../../components/ui/index.ts';
import { getPlaceDetails } from '../../lib/api/endpoints.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import { PlaceAutocomplete, type PlaceSelection } from '../places/index.ts';
import type { UnplacedStop } from './mapModel.ts';
import { locateStop } from './planEdits.ts';

export function FindPlaceDialog({
  tripId,
  trip,
  stop,
  onClose,
  onFound,
}: {
  tripId: string;
  trip: Itinerary;
  stop: UnplacedStop;
  onClose: () => void;
  onFound: (activityId: string) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const choose = async (selection: PlaceSelection) => {
    setText(selection.name);
    setProblem(null);
    pending.current?.abort();
    const { ref } = selection;
    if (!ref) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    let { location } = selection;
    if (!location) {
      // Some providers only give the position with the details.
      setBusy(true);
      try {
        const { place } = await getPlaceDetails(
          { id: ref.id, provider: ref.provider, name: stop.title },
          { signal: controller.signal },
        );
        location = place.location;
      } catch {
        if (controller.signal.aborted) return;
        setBusy(false);
        setProblem('That place could not be looked up. Please try again.');
        return;
      }
      if (controller.signal.aborted) return;
      setBusy(false);
    }
    if (!location) {
      setProblem('That result has no position. Please pick another.');
      return;
    }
    if (locateStop(tripId, stop, ref, location)) onFound(stop.activityId);
    onClose();
  };

  const searchUrl = activityMapsUrl(stop.activity, trip);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Find “${stop.title}” on the map`}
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
          placeholder={stop.title}
          value={text}
          {...(trip.center ? { near: trip.center } : {})}
          onSelect={(selection) => void choose(selection)}
          autoFocus
        />
        <p role="status" className="mt-2 flex items-center gap-2 text-caption text-muted-foreground">
          {busy ? (
            <>
              <Spinner size="sm" /> Looking up its position…
            </>
          ) : null}
        </p>
        {problem ? (
          <p role="alert" className="text-caption text-danger">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
