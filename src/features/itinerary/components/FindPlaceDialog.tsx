/** Matching a stop to a real place, so that it can be shown on the map and checked. */

import { useState, type FormEvent } from 'react';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Skeleton,
} from '../../../components/ui/index.ts';
import { usePlaceSearch } from '../../../lib/api/queries.ts';
import { useTrip } from '../../../lib/stores/trips.ts';
import { searchCentre } from '../../../lib/trip/selectors.ts';
import type { ActivityPatch } from '../../../../shared/ops.ts';
import type { PlaceSummary } from '../../../../shared/schemas.ts';
import { PlaceCard } from '../../places/index.ts';
import { locate } from '../model/drag.ts';

export interface FindPlaceDialogProps {
  tripId: string;
  activityId: string;
  onChoose: (patch: ActivityPatch) => void;
  onClose: () => void;
}

export default function FindPlaceDialog({ tripId, activityId, onChoose, onClose }: FindPlaceDialogProps) {
  const trip = useTrip(tripId);
  const found = trip ? locate(trip, activityId) : null;
  const city = found?.day.city ?? trip?.destination ?? '';
  const [text, setText] = useState(found?.activity.title ?? '');
  const [query, setQuery] = useState(found?.activity.title ?? '');
  const centre = trip ? searchCentre(trip, found?.day.dayNumber) : undefined;
  const search = usePlaceSearch(
    trip && query.trim().length >= 2
      ? {
          q: `${query.trim()} ${city}`.trim().slice(0, 200),
          ...(centre ? { lat: centre.lat, lng: centre.lng } : {}),
          limit: 5,
        }
      : null,
  );
  if (!trip || !found) return null;

  const choose = (place: PlaceSummary) => {
    const address = place.provider === 'google' ? undefined : place.address;
    onChoose({
      place: { provider: place.provider, id: place.id },
      ...(place.location ? { coordinates: place.location } : {}),
      ...(address ? { location: address.slice(0, 300) } : {}),
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setQuery(text);
  };
  const places = search.data?.places ?? [];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Find this place"
      description={`Which place is “${found.activity.title}”? Choosing it puts it on the map and lets it be checked.`}
    >
      <div className="flex flex-col gap-4">
        <form role="search" onSubmit={submit} className="flex items-end gap-2">
          <Field label="Search for" className="flex-1">
            <Input value={text} maxLength={150} data-autofocus="" onChange={(e) => setText(e.target.value)} />
          </Field>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        <div aria-live="polite" className="sr-only">
          {search.isFetching
            ? 'Searching'
            : search.data
              ? `${places.length} ${places.length === 1 ? 'place' : 'places'} found`
              : ''}
        </div>
        {search.isError ? (
          <ErrorState
            title="The search did not work"
            message={search.error.message}
            compact
            onRetry={() => void search.refetch()}
          />
        ) : search.isFetching && places.length === 0 ? (
          <div className="flex flex-col gap-2" aria-hidden="true">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : places.length === 0 ? (
          <EmptyState title="Nothing found" description="Try a shorter name, or add the street." />
        ) : (
          <ul aria-label="Matching places" className="flex flex-col gap-2">
            {places.map((place) => (
              <li key={`${place.provider}:${place.id}`}>
                <PlaceCard
                  place={place}
                  compact
                  actions={
                    <Button
                      size="sm"
                      aria-label={`Use this place: ${place.name}`}
                      onClick={() => choose(place)}
                    >
                      Use this place
                    </Button>
                  }
                />
              </li>
            ))}
          </ul>
        )}
        {places.length > 0 && search.data?.attributions?.length ? (
          <p className="text-xs text-muted-foreground">{search.data.attributions.join(' · ')}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
