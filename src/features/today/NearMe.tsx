/**
 * Open places around the traveler (or around the current stop, without their location), ranked by
 * closeness and taste, ready to go into today. Searched live; nothing here is kept.
 */

import { LocateFixed, Navigation, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  ErrorState,
  Skeleton,
  toast,
  ToggleChip,
} from '../../components/ui/index.ts';
import { usePlaceSearch } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { estimateTravel, haversineMeters } from '../../../shared/engine/geo.ts';
import { googleMapsDirectionsUrl } from '../../../shared/links.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import { scoreForProfile } from '../../../shared/personalization.ts';
import type {
  ActivityType,
  Itinerary,
  LatLng,
  PlaceSummary,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { PlaceCard, standingOut } from '../places/index.ts';
import { applyChange, type Change } from './actions.ts';
import { movedText } from './format.ts';
import { planInsert } from './replan.ts';
import type { TodayLocation } from './useTodayLocation.ts';

interface Category {
  label: string;
  type: string;
  kind: ActivityType;
  minutes: number;
}

const CATEGORIES: readonly Category[] = [
  { label: 'Coffee', type: 'cafe', kind: 'food', minutes: 30 },
  { label: 'Food', type: 'restaurant', kind: 'food', minutes: 60 },
  { label: 'Museum', type: 'museum', kind: 'culture', minutes: 90 },
  { label: 'Viewpoint', type: 'viewpoint', kind: 'nature', minutes: 30 },
  { label: 'Park', type: 'park', kind: 'nature', minutes: 45 },
  { label: 'Pharmacy', type: 'pharmacy', kind: 'custom', minutes: 15 },
  { label: 'ATM', type: 'atm', kind: 'custom', minutes: 10 },
  { label: 'Toilets', type: 'toilets', kind: 'custom', minutes: 10 },
  { label: 'Supermarket', type: 'supermarket', kind: 'shopping', minutes: 30 },
];

/** Distances within one step count as equal, so that the traveler's taste can decide. */
const STEP_METERS = 200;
/** A position changes by a few meters all the time: only from this far on is it another place to search. */
const MOVED_METERS = 150;
const SHOWN = 5;

export interface Anchor {
  /** "you" or the name of a stop. */
  name: string;
  at: LatLng;
}

export function NearMe({
  tripId,
  trip,
  dayNumber,
  anchor,
  freeFrom,
  booked,
  preferences,
  location,
  readOnly,
  onApplied,
}: {
  tripId: string;
  trip: Itinerary;
  dayNumber: number | undefined;
  /** The stop to search around when there is no position. */
  anchor: Anchor | undefined;
  /** Minute of the day from which the traveler is free. */
  freeFrom: number;
  booked: ReadonlySet<string>;
  preferences: TravelPreferences;
  location: TodayLocation;
  readOnly: boolean;
  onApplied: (change: Change) => void;
}) {
  const online = useOnlineStatus();
  const profile = useProfileStore((s) => s.profile);
  const { status, placeDetailsUi } = useCapabilities();
  const [category, setCategory] = useState<Category>();
  /** Asked for when nothing is open: the closed places are worth knowing too. */
  const [closedToo, setClosedToo] = useState(false);
  const around: Anchor | undefined = location.here ? { name: 'you', at: location.here } : anchor;
  const [origin, setOrigin] = useState(around?.at);
  if (around && (!origin || haversineMeters(origin, around.at) > MOVED_METERS)) setOrigin(around.at);

  const query = usePlaceSearch(
    online && category && around && origin
      ? {
          type: category.type,
          lat: origin.lat,
          lng: origin.lng,
          radius: 1500,
          openNow: !closedToo,
          limit: 12,
        }
      : null,
  );

  const meters = (place: PlaceSummary) =>
    place.location && around ? haversineMeters(around.at, place.location) : undefined;
  const step = (place: PlaceSummary) => Math.floor((meters(place) ?? Number.MAX_SAFE_INTEGER) / STEP_METERS);
  const suits = (place: PlaceSummary) =>
    category ? scoreForProfile({ type: category.kind, tags: place.types ?? [] }, profile) : 0;
  const results = (query.data?.places ?? [])
    .filter((place) => closedToo || place.openNow !== false)
    .sort(
      (a, b) =>
        Number(a.openNow === false) - Number(b.openNow === false) || step(a) - step(b) || suits(b) - suits(a),
    )
    .slice(0, SHOWN);
  const standsOut = standingOut(results.map(suits));

  // Where Google's names may only be shown by Google's own component, the card says what was asked.
  const ownWords = (place: PlaceSummary) =>
    place.provider === 'google' && !(status === 'ready' && placeDetailsUi === 'api');
  const nameOf = (place: PlaceSummary, index: number) =>
    ownWords(place) ? `${category?.label ?? 'Place'}, result ${index + 1}` : place.name;

  const add = (place: PlaceSummary) => {
    if (!category || dayNumber === undefined) return;
    const google = place.provider === 'google';
    const activity: NewActivity = {
      // A Google name or address may not be kept: the stop keeps our words and the place id.
      title: google ? category.label : place.name,
      ...(google || !place.address ? {} : { location: place.address }),
      type: category.kind,
      durationMinutes: category.minutes,
      place: { provider: place.provider, id: place.id },
      ...(place.location ? { coordinates: place.location } : {}),
    };
    const walk = estimateTravel('walk', meters(place) ?? 0).durationMinutes;
    const insertion = planInsert(trip, dayNumber, activity, freeFrom + walk, booked, preferences);
    if (!insertion) {
      toast.info('There is no room for it now', {
        description: 'It would push a stop that is booked, locked or a journey.',
      });
      return;
    }
    const change = applyChange(
      tripId,
      insertion.ops,
      'Add a nearby place',
      `Added to today at ${insertion.time}.`,
      movedText(insertion.shifts),
    );
    if (change) onApplied(change);
  };

  return (
    <Card as="section" aria-labelledby="near-me" className="flex flex-col gap-3 p-4">
      <h2 id="near-me" className="text-subheading">
        Near me
      </h2>
      {!online ? (
        <p className="text-sm text-muted-foreground">Looking for places needs a connection.</p>
      ) : (
        <>
          {location.here ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="info" icon={<LocateFixed aria-hidden="true" />}>
                Using your location
              </Badge>
              <Button variant="link" size="sm" onClick={location.forget}>
                Stop using it
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2">
              <p className="max-w-full text-sm break-words text-muted-foreground">
                {anchor
                  ? `Searching around ${anchor.name}. Share your location to search around you and to time your next departure from where you are.`
                  : 'Share your location to search around you.'}{' '}
                Your position is sent with the search, used for nothing else, and forgotten when you leave
                this page.
              </p>
              <Button
                variant="outline"
                size="sm"
                loading={location.asking}
                leadingIcon={<LocateFixed aria-hidden="true" />}
                onClick={location.share}
              >
                Use my location
              </Button>
              <p role="status" className="text-sm text-danger empty:sr-only">
                {location.problem}
              </p>
            </div>
          )}

          {around ? (
            <>
              <div role="group" aria-label="What are you looking for" className="flex flex-wrap gap-2">
                {CATEGORIES.map((c) => (
                  <ToggleChip
                    key={c.type}
                    selected={category?.type === c.type}
                    onSelectedChange={(on) => {
                      setCategory(on ? c : undefined);
                      setClosedToo(false);
                    }}
                  >
                    {c.label}
                  </ToggleChip>
                ))}
              </div>
              <p role="status" className="sr-only">
                {category && query.data ? `${countLabel(results.length, 'place')} found.` : ''}
              </p>
              {!category ? null : query.isError ? (
                <ErrorState
                  compact
                  title="The search did not work"
                  message="Check your connection and try again."
                  onRetry={() => void query.refetch()}
                  retrying={query.isFetching}
                />
              ) : query.isPending ? (
                <div className="flex flex-col gap-2" aria-label="Searching">
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              ) : results.length === 0 ? (
                <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
                  <p>
                    Nothing {closedToo ? '' : 'open '}turned up within a short walk of {around.name}.
                  </p>
                  {closedToo ? null : (
                    <Button size="sm" variant="outline" onClick={() => setClosedToo(true)}>
                      Show closed places too
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="flex flex-col gap-2">
                  {results.map((place, i) => {
                    const name = nameOf(place, i);
                    const directions = place.location
                      ? googleMapsDirectionsUrl({
                          destination: {
                            name,
                            coordinates: place.location,
                            ...(place.provider === 'google' ? { placeId: place.id } : {}),
                          },
                          mode: 'walk',
                        })
                      : null;
                    return (
                      <li key={`${place.provider}:${place.id}`}>
                        <PlaceCard
                          place={{ ...place, name }}
                          compact
                          googleDetails
                          distanceMeters={meters(place)}
                          {...(standsOut(suits(place))
                            ? { note: <Badge tone="accent">Your kind of place</Badge> }
                            : {})}
                          actions={
                            <>
                              {!readOnly && dayNumber !== undefined ? (
                                <Button
                                  size="sm"
                                  leadingIcon={<Plus aria-hidden="true" />}
                                  aria-label={`Add ${name} to today`}
                                  onClick={(event) => {
                                    // a double click adds it once
                                    if (event.detail <= 1) add(place);
                                  }}
                                >
                                  Add to today
                                </Button>
                              ) : null}
                              {directions ? (
                                <a
                                  href={directions.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Directions to ${name} (opens in a new tab)`}
                                  className={buttonClass({ variant: 'outline', size: 'sm' })}
                                >
                                  <Navigation aria-hidden="true" />
                                  Directions
                                </a>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Details for ${name}`}
                                onClick={() =>
                                  useUiStore.getState().openDetails({
                                    place: { provider: place.provider, id: place.id },
                                    name,
                                  })
                                }
                              >
                                Details
                              </Button>
                            </>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              None of today's stops has a place on the map to search around.
            </p>
          )}
        </>
      )}
    </Card>
  );
}
