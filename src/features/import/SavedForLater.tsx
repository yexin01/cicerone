/** The pre-trip inbox: what was kept on this device before there was a trip to put it in. */

import { ChevronDown, FolderInput, Trash2 } from 'lucide-react';
import {
  Button,
  Card,
  Collapsible,
  ExternalLink,
  IconButton,
  LinkButton,
  Menu,
  MenuItem,
  toast,
} from '../../components/ui/index.ts';
import { useTripList } from '../../lib/stores/trips.ts';
import { countLabel, tripName } from '../../lib/trip/labels.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { moveToTrip } from './actions.ts';
import { useInboxStore } from './inbox.ts';
import { sourceLink } from './places.ts';

const nameOf = (item: WishlistItem) =>
  item.analysis?.possibleName || item.source?.title || item.content.split('\n', 1)[0]?.slice(0, 80) || 'Note';

/** "4 May 2026", in the traveler's own time zone. */
const savedOn = (timestamp: string | undefined) => {
  const at = timestamp ? new Date(timestamp) : null;
  return at && !Number.isNaN(at.getTime())
    ? at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
};

function discard(item: WishlistItem): void {
  const removed = useInboxStore.getState().remove(item.id);
  if (!removed) return;
  toast.success(`Deleted ${nameOf(item)}`, { action: { label: 'Undo', onClick: removed.restore } });
}

export function SavedForLater({ tripId, headingLevel }: { tripId?: string; headingLevel: 2 | 3 }) {
  const items = useInboxStore((state) => state.items);
  const problem = useInboxStore((state) => state.error);
  if (items.length === 0) return null;
  const Heading = `h${headingLevel}` as const;
  return (
    <section aria-label="Saved for later" className="flex flex-col gap-2">
      <Heading className="text-subheading">Saved for later</Heading>
      <p className="text-caption text-muted-foreground">
        {problem ? problem.message : 'Kept on this device until you move it to a trip or delete it.'}
      </p>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <Item key={item.id} item={item} {...(tripId ? { tripId } : {})} />
        ))}
      </ul>
    </section>
  );
}

function Item({ item, tripId }: { item: WishlistItem; tripId?: string }) {
  const trips = useTripList();
  const name = nameOf(item);
  const places = item.places ?? [];
  const source = sourceLink(item);
  const when = savedOn(item.createdAt);
  return (
    <Card as="li" className="flex min-w-0 flex-col gap-2 p-3">
      <div className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="font-medium break-words">{name}</p>
          <p className="text-caption text-muted-foreground">
            {[places.length > 0 ? countLabel(places.length, 'place') : 'Note', when && `saved ${when}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {source ? (
            <p className="text-caption text-muted-foreground">
              From{' '}
              <ExternalLink href={source.url} className="break-all">
                {source.label}
              </ExternalLink>
            </p>
          ) : null}
        </div>
        <IconButton label={`Delete ${name}`} size="sm" onClick={() => discard(item)}>
          <Trash2 aria-hidden="true" />
        </IconButton>
      </div>
      {places.length > 0 ? (
        <Collapsible
          title={
            <span className="text-caption">
              Show {places.length === 1 ? 'the place' : 'the places'}{' '}
              <span className="sr-only">in {name}</span>
            </span>
          }
          triggerClassName="min-h-9 font-medium"
        >
          <ul className="flex list-disc flex-col gap-0.5 pl-5 text-sm">
            {places.map((place, index) => (
              <li key={`${place.name}-${index}`} className="break-words">
                {place.name}
              </li>
            ))}
          </ul>
        </Collapsible>
      ) : null}
      {tripId ? (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          leadingIcon={<FolderInput aria-hidden="true" className="size-4" />}
          aria-label={`Move to this trip: ${name}`}
          onClick={() => moveToTrip(tripId, item)}
        >
          Move to this trip
        </Button>
      ) : trips.length > 0 ? (
        <Menu
          label={`Move ${name} to a trip`}
          trigger={
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              leadingIcon={<FolderInput aria-hidden="true" className="size-4" />}
              trailingIcon={<ChevronDown aria-hidden="true" className="size-4" />}
              aria-label={`Move to a trip: ${name}`}
            >
              Move to a trip
            </Button>
          }
        >
          {trips.map((entry) => (
            <MenuItem key={entry.id} onSelect={() => moveToTrip(entry.id, item)}>
              {tripName(entry.trip)}
            </MenuItem>
          ))}
        </Menu>
      ) : (
        <LinkButton size="sm" variant="outline" className="self-start" to="/plan">
          Plan a trip for it
        </LinkButton>
      )}
    </Card>
  );
}
