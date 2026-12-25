// Walking-skeleton version: the places workstream (U2b) replaces this file and keeps the props.
import { Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  Select,
  toast,
} from '../../components/ui/index.ts';
import { usePlaceSearch } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { findStop, locatedStops } from '../../lib/trip/selectors.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import type { Itinerary, LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { PlaceCard } from './PlaceCard.tsx';
import { activityFromPlace } from './activityFromPlace.ts';

const RADIUS_METERS = 1500;

/** Where to search around: the selected stop, the stay, or else where the day shown begins. */
function anchorOf(
  trip: Itinerary,
  selectedId: string | null,
  day: number | null,
): { name: string; at: LatLng } | null {
  const selected = selectedId ? findStop(trip, selectedId) : undefined;
  if (selected?.activity.coordinates) {
    return { name: selected.activity.title, at: selected.activity.coordinates };
  }
  const stay = trip.logistics.accommodation;
  if (stay.coordinates) return { name: stay.name || 'your stay', at: stay.coordinates };
  // A city's center can be far from anything planned: prefer a stop.
  const first = locatedStops(trip, day ?? undefined)[0] ?? locatedStops(trip)[0];
  if (first?.activity.coordinates) return { name: first.activity.title, at: first.activity.coordinates };
  return trip.center ? { name: `the center of ${trip.destination}`, at: trip.center } : null;
}

export function NearbySearchPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const open = useUiStore((s) => s.activePanel === 'places');
  const { attributions } = useCapabilities();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [chosenDay, setChosenDay] = useState<number | null>(null);
  const anchor = trip ? anchorOf(trip, selectedId, selectedDay) : null;
  const results = usePlaceSearch(
    anchor && query
      ? { q: query, lat: anchor.at.lat, lng: anchor.at.lng, radius: RADIUS_METERS, limit: 6 }
      : null,
  );
  const places = results.data?.places;

  // Results are pinned on the map while this panel is the open one.
  useEffect(() => {
    if (!open || !places?.length) return;
    useUiStore.getState().setPreviewPlaces({ source: 'search', places });
    return () => useUiStore.getState().clearPreviewPlaces('search');
  }, [open, places]);

  if (!trip) return null;
  const day = chosenDay ?? selectedDay ?? trip.days[0]?.dayNumber;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setQuery(text.trim());
  };

  const add = (place: PlaceSummary) => {
    if (day === undefined) return;
    const result = editTrip(
      tripId,
      [{ op: 'add_activity', dayNumber: day, activity: activityFromPlace(place, query) }],
      { label: `Add a stop to day ${day}` },
    );
    if (result?.applied) toast.success(`Added to day ${day}`);
    else toast.error('Could not add this place');
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <form onSubmit={submit} className="flex flex-col gap-2" role="search" aria-label="Explore nearby">
        <Field label="Search nearby" hint={anchor ? `Around ${anchor.name}` : undefined}>
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Coffee, museum, pharmacy"
            enterKeyHint="search"
          />
        </Field>
        <Button
          type="submit"
          leadingIcon={<Search aria-hidden="true" className="size-4" />}
          disabled={!anchor}
        >
          Search
        </Button>
      </form>

      {!anchor ? (
        <EmptyState compact title="Nothing to search around" description="This trip has no located stops." />
      ) : !query ? (
        <EmptyState
          compact
          title="Explore nearby"
          description="Search for food, sights or anything else close to your stops."
        />
      ) : results.isPending ? (
        <LoadingBlock label="Searching" />
      ) : results.isError ? (
        <ErrorState compact message={results.error.message} onRetry={() => void results.refetch()} />
      ) : places?.length ? (
        <>
          {!readOnly && trip.days.length > 1 ? (
            <Field label="Add to">
              <Select
                value={String(day)}
                onValueChange={(value) => setChosenDay(Number(value))}
                options={trip.days.map((d) => ({ value: String(d.dayNumber), label: `Day ${d.dayNumber}` }))}
              />
            </Field>
          ) : null}
          <ul className="flex flex-col gap-3" aria-label="Search results">
            {places.map((place) => (
              <li key={`${place.provider}:${place.id}`}>
                <PlaceCard
                  place={place}
                  compact
                  actions={
                    <>
                      {readOnly ? null : (
                        <Button
                          size="sm"
                          onClick={() => add(place)}
                          aria-label={`Add to day ${day}: ${place.name}`}
                        >
                          Add to day {day}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Details for ${place.name}`}
                        onClick={() =>
                          useUiStore.getState().openDetails({
                            place: { provider: place.provider, id: place.id },
                            name: place.name,
                          })
                        }
                      >
                        Details
                      </Button>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{attributions.join(' · ')}</p>
        </>
      ) : (
        <EmptyState compact title="No places found" description="Try another word or select another stop." />
      )}
    </div>
  );
}
