import { Compass, Map as MapIcon, Plus, Search, SearchX } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  Skeleton,
  Switch,
  ToggleChip,
} from '../../components/ui/index.ts';
import { usePlaceSearch } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { allStops, findStop } from '../../lib/trip/selectors.ts';
import { stopFromPlace } from '../../lib/trip/stopFromPlace.ts';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { PlaceCard } from './PlaceCard.tsx';
import { CATEGORIES, anchorsOf, rankNearby, resultName, type Anchor, type Category } from './nearby.ts';
import { addToDay } from './planActions.ts';

const LIMIT = 8;
const MAX_RADIUS = 50_000;

interface Wanted {
  words: string;
  category?: Category;
}

export function NearbySearchPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const activePanel = useUiStore((s) => s.activePanel);
  const here = useUiStore((s) => s.userLocation?.location);
  const profile = useProfileStore((s) => s.profile);
  const { placeDetailsUi } = useCapabilities();
  const workspace = useTripWorkspace();
  const online = useOnlineStatus();

  const [text, setText] = useState('');
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const [openNow, setOpenNow] = useState(false);
  /** Multiplies the radius after "Search a wider area". */
  const [reach, setReach] = useState(1);
  /** The day to add to and the place to search around hold until another stop is selected. */
  const [chosenDay, setChosenDay] = useState<{ day: number; selection: string | null } | null>(null);
  /** As it was when it was chosen or last searched: a find added to the plan moves the middle of a day. */
  const [chosenAnchor, setChosenAnchor] = useState<{
    anchor: Anchor;
    day: number | undefined;
    selection: string | null;
  } | null>(null);
  const [onMap, setOnMap] = useState(false);

  const selected = trip && selectedId ? findStop(trip, selectedId) : undefined;
  // What is searched follows the plan; where results go can be changed without moving the search.
  const planDay = selected?.dayNumber ?? selectedDay ?? trip?.days[0]?.dayNumber;
  const day = chosenDay && chosenDay.selection === selectedId ? chosenDay.day : planDay;
  const anchors = trip ? anchorsOf(trip, { selectedId, dayNumber: planDay, here }) : [];
  const offered = (key: string) => anchors.find((a) => a.key === key);
  const held =
    chosenAnchor?.selection === selectedId &&
    (chosenAnchor.day === planDay || offered(chosenAnchor.anchor.key))
      ? chosenAnchor.anchor
      : undefined;
  const anchor = held ?? anchors[0];
  const radius = anchor ? Math.min(MAX_RADIUS, anchor.radius * reach) : 0;

  // Only a submitted search or a chosen category changes this: typing asks the server nothing.
  const results = usePlaceSearch(
    anchor && wanted
      ? {
          q: wanted.words,
          ...(wanted.category ? { type: wanted.category.type } : {}),
          lat: anchor.at.lat,
          lng: anchor.at.lng,
          radius,
          ...(openNow ? { openNow: true } : {}),
          limit: LIMIT,
        }
      : null,
  );
  const searched = wanted?.words;
  const places = wanted ? results.data?.places : undefined;
  const ranked = places && anchor ? rankNearby(places, anchor.at, wanted?.words ?? '', profile) : [];

  // Results are pinned while this panel is open, or while the map it sent the traveler to shows.
  const open = activePanel === 'places';
  const followed = onMap && activePanel === null && workspace?.mapVisible === true;
  if (onMap && !followed && !open) setOnMap(false);
  const pinned = open || followed;
  useEffect(() => {
    if (!pinned || !places?.length) return;
    useUiStore.getState().setPreviewPlaces({ source: 'search', places, ...(searched ? { searched } : {}) });
    return () => useUiStore.getState().clearPreviewPlaces('search');
  }, [pinned, places, searched]);

  if (!trip) return null;

  const searchAround = (key: string) => {
    setReach(1);
    const chosen = offered(key) ?? held;
    if (chosen) setChosenAnchor({ anchor: chosen, day: planDay, selection: selectedId });
  };
  const find = (next: Wanted) => {
    if (anchor) searchAround(anchor.key);
    setWanted(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words.length >= 2) find({ words });
  };

  const add = (place: PlaceSummary) => {
    if (day === undefined || !wanted) return;
    addToDay(trip, tripId, day, stopFromPlace(place, { searched: wanted.words }));
  };

  const planned = new Set(allStops(trip).flatMap((s) => s.activity.place?.id ?? []));
  // Where only Google may describe its places, every result carries our search words as its name.
  const nameOf = (place: PlaceSummary, index: number) =>
    place.provider === 'google' && placeDetailsUi === 'google_ui_kit'
      ? resultName(wanted?.words ?? '', index)
      : place.name;
  const credits = [...new Set(results.data?.attributions ?? [])];
  const canShowMap = workspace && (workspace.mode !== 'desktop' || !workspace.mapVisible);

  if (!anchor) {
    return (
      <div className="p-4">
        <EmptyState
          compact
          icon={<Compass />}
          title="Nothing to search around"
          description="This trip has no located stops yet."
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <form onSubmit={submit} className="flex flex-col gap-3" role="search" aria-label="Explore nearby">
        <Field label="Search around">
          <Select
            value={anchor.key}
            onValueChange={searchAround}
            options={(offered(anchor.key) ? anchors : [anchor, ...anchors]).map((a) => ({
              value: a.key,
              label: a.label,
            }))}
          />
        </Field>
        <div className="flex items-end gap-2">
          <Field label="Search nearby" hideLabel className="flex-1">
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Anything: ramen, bookshop…"
              enterKeyHint="search"
              minLength={2}
              maxLength={120}
              leading={<Search aria-hidden="true" />}
            />
          </Field>
          <Button type="submit">Search</Button>
        </div>
      </form>

      {/* one swipeable row on a phone, where height is short */}
      <div
        role="group"
        aria-label="Quick searches"
        className="flex gap-1.5 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:py-0.5 md:flex-wrap"
      >
        {CATEGORIES.map((item) => (
          <ToggleChip
            key={item.id}
            className="shrink-0"
            selected={wanted?.category?.id === item.id}
            onSelectedChange={(on) => {
              if (on) find({ words: item.words, category: item });
              else setWanted(null);
            }}
          >
            {item.label}
          </ToggleChip>
        ))}
      </div>
      <Switch label="Open now only" checked={openNow} onCheckedChange={setOpenNow} />

      <p role="status" className="sr-only">
        {places ? `${places.length} ${places.length === 1 ? 'place' : 'places'} found` : ''}
      </p>

      {!wanted ? (
        <EmptyState
          compact
          icon={<Compass />}
          title="Explore nearby"
          description="Pick a quick search or type your own to see what is close to your plan."
        />
      ) : results.isError ? (
        <ErrorState compact message={results.error.message} onRetry={() => void results.refetch()} />
      ) : !places ? (
        !online ? (
          <Callout tone="info">You are offline. Searching needs a connection.</Callout>
        ) : (
          <div aria-busy="true" className="flex flex-col gap-3">
            <span className="sr-only">Searching</span>
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
        )
      ) : places.length === 0 ? (
        <EmptyState
          compact
          icon={<SearchX />}
          title="No places found"
          description={
            openNow
              ? 'Nothing open was found here. Try without "Open now only", or look further.'
              : 'Try other words, or look further from here.'
          }
          action={
            radius < MAX_RADIUS ? (
              <Button size="sm" variant="outline" onClick={() => setReach((r) => r * 3)}>
                Search a wider area
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!readOnly && trip.days.length > 1 ? (
              <Field label="Add to" hideLabel className="w-40">
                <Select
                  value={String(day)}
                  onValueChange={(value) => setChosenDay({ day: Number(value), selection: selectedId })}
                  options={trip.days.map((d) => ({
                    value: String(d.dayNumber),
                    label: `Add to day ${d.dayNumber}`,
                  }))}
                />
              </Field>
            ) : (
              <p className="text-caption text-muted-foreground">
                {places.length} {places.length === 1 ? 'place' : 'places'}, closest first
              </p>
            )}
            {canShowMap ? (
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<MapIcon aria-hidden="true" />}
                onClick={() => {
                  workspace.showMap();
                  // on a desktop the panel stays open beside the map, and its pins with it
                  if (workspace.mode !== 'desktop') setOnMap(true);
                }}
              >
                Show on map
              </Button>
            ) : null}
          </div>
          <ul className="flex flex-col gap-2.5" aria-label="Search results">
            {ranked.map(({ place, distanceMeters, suits }, index) => {
              const name = nameOf(place, index);
              return (
                <li key={`${place.provider}:${place.id}`}>
                  <PlaceCard
                    place={{ ...place, name }}
                    compact
                    googleDetails
                    {...(distanceMeters === undefined ? {} : { distanceMeters })}
                    note={
                      planned.has(place.id) ? (
                        <Badge tone="info">In your plan</Badge>
                      ) : suits ? (
                        <Badge tone="accent">Suits your taste</Badge>
                      ) : undefined
                    }
                    actions={
                      <>
                        {readOnly || day === undefined ? null : (
                          <Button
                            size="sm"
                            leadingIcon={<Plus aria-hidden="true" />}
                            onClick={(event) => {
                              // the button stays, for a second visit: a double click is still one
                              if (event.detail <= 1) add(place);
                            }}
                            aria-label={`Add to day ${day}: ${name}`}
                          >
                            Add to day {day}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Details for ${name}`}
                          onClick={() =>
                            useUiStore.getState().openDetails({
                              place: { provider: place.provider, id: place.id },
                              name,
                              stop: stopFromPlace(place, { searched }),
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
          {credits.length > 0 ? <p className="text-xs text-muted-foreground">{credits.join(' · ')}</p> : null}
        </>
      )}
    </div>
  );
}
