/** The places a trip has collected, each with where it came from and whether it is in the plan yet. */

import { CalendarPlus, ChevronDown, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ExternalLink,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { ExtractedPlace, Itinerary, WishlistItem } from '../../../shared/schemas.ts';
import { addToPlan } from './actions.ts';
import { dayWith, sourceLink } from './places.ts';

const FIRST = 8;

interface Entry {
  key: string;
  item: WishlistItem;
  /** Absent for an item without places: a note. */
  place?: ExtractedPlace;
  index: number;
  name: string;
}

function entriesOf(wishlist: readonly WishlistItem[]): Entry[] {
  return wishlist.flatMap((item): Entry[] => {
    const places = item.places ?? [];
    if (places.length === 0) {
      const name = (item.analysis?.possibleName || item.content).slice(0, 120);
      return [{ key: item.id, item, index: -1, name }];
    }
    return places.map((place, index) => ({
      key: `${item.id}:${index}`,
      item,
      place,
      index,
      name: place.name,
    }));
  });
}

function remove(tripId: string, { item, index, name }: Entry): void {
  const trips = useTripsStore.getState();
  const label = `Remove ${name}`;
  const removed = trips.setWishlist(
    tripId,
    (list) =>
      list.flatMap((other) => {
        if (other.id !== item.id) return [other];
        const places = other.places?.filter((_, at) => at !== index) ?? [];
        return index >= 0 && places.length > 0 ? [{ ...other, places }] : [];
      }),
    { label },
  );
  if (!removed) return;
  toast.success(`Removed ${name}`, {
    action: {
      label: 'Undo',
      onClick: () => {
        const latest = useTripsStore.getState();
        if (latest.lastUndoLabel(tripId) === label) latest.undo(tripId);
      },
    },
  });
}

export function SavedPlaces({
  trip,
  tripId,
  headingLevel,
}: {
  trip: Itinerary;
  tripId: string;
  headingLevel: 2 | 3;
}) {
  const [all, setAll] = useState(false);
  const entries = entriesOf(trip.wishlist);
  // the newest imports first, which is what was just added
  const ordered = [...entries].reverse();
  const shown = all ? ordered : ordered.slice(0, FIRST);
  const Heading = `h${headingLevel}` as const;
  return (
    <section aria-label="Saved for this trip" className="flex flex-col gap-2">
      <Heading className="text-subheading">Saved for this trip</Heading>
      <Card>
        <ul className="divide-y divide-border">
          {shown.map((entry) => (
            <Row key={entry.key} entry={entry} trip={trip} tripId={tripId} />
          ))}
        </ul>
      </Card>
      {ordered.length > FIRST ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${ordered.length}`}
        </Button>
      ) : null}
    </section>
  );
}

function Row({ entry, trip, tripId }: { entry: Entry; trip: Itinerary; tripId: string }) {
  const { item, place, name } = entry;
  const planned = place ? dayWith(trip, place) : null;
  const source = sourceLink(item);
  const note = place ? place.note : item.analysis?.summary;
  return (
    <li className="flex min-w-0 flex-col gap-1.5 p-3">
      <div className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="font-medium break-words">{name}</p>
          {note ? <p className="line-clamp-2 text-caption text-muted-foreground">{note}</p> : null}
          {source ? (
            <p className="text-caption text-muted-foreground">
              From{' '}
              <ExternalLink href={source.url} className="break-all">
                {source.label}
              </ExternalLink>
            </p>
          ) : null}
        </div>
        <IconButton label={`Remove ${name}`} size="sm" onClick={() => remove(tripId, entry)}>
          <Trash2 aria-hidden="true" />
        </IconButton>
      </div>
      {planned !== null ? (
        <p>
          <Badge tone="success">In your plan, day {planned}</Badge>
        </p>
      ) : place ? (
        <Menu
          label={`Add ${name} to the plan`}
          trigger={
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              leadingIcon={<CalendarPlus aria-hidden="true" className="size-4" />}
              trailingIcon={<ChevronDown aria-hidden="true" className="size-4" />}
              aria-label={`Add to plan: ${name}`}
            >
              Add to plan
            </Button>
          }
        >
          <MenuItem onSelect={() => addToPlan(tripId, [place], item, 'best')}>Best day</MenuItem>
          <MenuSeparator />
          {trip.days.map((day) => (
            <MenuItem key={day.dayNumber} onSelect={() => addToPlan(tripId, [place], item, day.dayNumber)}>
              Day {day.dayNumber}: {formatDate(day.date)}
            </MenuItem>
          ))}
        </Menu>
      ) : null}
    </li>
  );
}
