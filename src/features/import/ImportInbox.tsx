// Walking-skeleton version: the import workstream (U5b) replaces this file and keeps the props.
import { Ticket } from 'lucide-react';
import { useEffect, useEffectEvent, useState, type FormEvent } from 'react';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  ExternalLink,
  Field,
  Select,
  Spinner,
  Textarea,
  toast,
} from '../../components/ui/index.ts';
import { useImportText, useImportUrl } from '../../lib/api/queries.ts';
import { useTrip, useTripList, useTripMeta, useTripsStore } from '../../lib/stores/trips.ts';
import { countLabel, tripName } from '../../lib/trip/labels.ts';
import { recordWishlistSave } from '../../lib/trip/signals.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { ImportResponse } from '../../../shared/api.ts';
import type { ExtractedPlace, WishlistItem } from '../../../shared/schemas.ts';
import { BookingImportDialog } from './BookingImportDialog.tsx';

export function ImportInbox({ tripId, initialText = '' }: { tripId?: string; initialText?: string }) {
  const [text, setText] = useState(initialText);
  const [bookingOpen, setBookingOpen] = useState(false);
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const fromUrl = useImportUrl({ handlesErrors: true });
  const fromText = useImportText({ handlesErrors: true });
  const pending = fromUrl.isPending || fromText.isPending;
  const [result, setResult] = useState<ImportResponse | null>(null);
  const error = fromUrl.error ?? fromText.error;

  const { cancel: cancelUrl } = fromUrl;
  const { cancel: cancelText } = fromText;
  // Leaving the inbox abandons what was still being read.
  useEffect(
    () => () => {
      cancelUrl();
      cancelText();
    },
    [cancelUrl, cancelText],
  );

  const read = (value: string) => {
    const input = value.trim();
    if (!input) return;
    setResult(null);
    fromUrl.reset();
    fromText.reset();
    const context = trip
      ? { destinationHint: trip.destination, ...(trip.center ? { near: trip.center } : {}) }
      : {};
    if (isSafeHttpUrl(input)) fromUrl.mutate({ url: input, ...context }, { onSuccess: setResult });
    else fromText.mutate({ text: input, ...context }, { onSuccess: setResult });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    read(text);
  };

  // A shared link or text starts being read at once. The timer makes that happen a single time,
  // also under StrictMode, which mounts, unmounts and mounts again straight away.
  const readShared = useEffectEvent(() => read(initialText));
  useEffect(() => {
    if (!initialText) return;
    const timer = setTimeout(readShared, 0);
    return () => clearTimeout(timer);
  }, [initialText]);

  return (
    // Inside the trip's side panel it needs its own padding; on its own page it does not.
    <div className={tripId ? 'flex flex-col gap-4 p-4 text-sm' : 'flex flex-col gap-4 text-sm'}>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <Field label="Paste a link or some notes" hint="Cicerone picks out the places for you to check.">
          <Textarea
            rows={3}
            maxLength={200_000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={pending || !text.trim()}>
            Read it
          </Button>
          {tripId && !readOnly ? (
            <Button
              variant="outline"
              leadingIcon={<Ticket aria-hidden="true" className="size-4" />}
              onClick={() => setBookingOpen(true)}
            >
              Add a booking
            </Button>
          ) : null}
        </div>
      </form>

      {pending ? (
        <div role="status" className="flex items-center gap-3">
          <Spinner size="sm" />
          <span>Reading</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              cancelUrl();
              cancelText();
            }}
          >
            Cancel
          </Button>
        </div>
      ) : null}
      {error ? (
        <Callout tone="danger" live title="Could not read that">
          {error.message}
        </Callout>
      ) : null}
      {result ? (
        <Review
          key={result.item.id}
          result={result}
          tripId={readOnly ? undefined : tripId}
          onSaved={() => {
            setResult(null);
            setText('');
          }}
        />
      ) : null}

      {trip && trip.wishlist.length > 0 ? <Saved items={trip.wishlist} /> : null}

      {tripId ? (
        <BookingImportDialog tripId={tripId} open={bookingOpen} onOpenChange={setBookingOpen} />
      ) : null}
    </div>
  );
}

/** What to say about a place no provider matched. A file or map link may still have pinned it. */
function unmatched(place: ExtractedPlace): string | undefined {
  if (place.place) return undefined;
  return place.location ? 'Pinned where your source puts it' : 'Not found on the map yet';
}

function Review({
  result,
  tripId,
  onSaved,
}: {
  result: ImportResponse;
  tripId: string | undefined;
  onSaved: () => void;
}) {
  const places = result.item.places ?? [];
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [chosen, setChosen] = useState('');
  const trips = useTripList();
  const target = tripId ?? chosen;
  const kept = places.filter((_, index) => !left.has(index));
  const source = result.item.source?.url;

  const save = () => {
    const item: WishlistItem = { ...result.item, places: kept, createdAt: new Date().toISOString() };
    const saved = useTripsStore
      .getState()
      .setWishlist(target, (list) => [...list.filter((i) => i.id !== item.id), item], {
        label: `Save ${countLabel(kept.length, 'place')}`,
      });
    if (!saved) {
      toast.error('Could not save to that trip');
      return;
    }
    const destination = useTripsStore.getState().trips[target]?.destination;
    for (const place of kept) recordWishlistSave(place, destination);
    toast.success(`Saved ${countLabel(kept.length, 'place')} to your wishlist`);
    onSaved();
  };

  return (
    <Card as="section" aria-label="What was found" className="flex flex-col gap-3 p-3">
      <h3 className="text-subheading">{countLabel(places.length, 'place')} found</h3>
      {result.notices.map((notice) => (
        <p key={notice} className="text-muted-foreground">
          {notice}
        </p>
      ))}
      {source ? (
        <p className="text-caption">
          From{' '}
          <ExternalLink href={source} showHost>
            {result.item.source?.title ?? 'the source'}
          </ExternalLink>
        </p>
      ) : null}
      {places.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {places.map((place, index) => (
            <li key={`${place.name}-${index}`}>
              <Checkbox
                label={place.name}
                description={place.note ?? unmatched(place)}
                checked={!left.has(index)}
                onCheckedChange={(on) =>
                  setLeft((current) => {
                    const next = new Set(current);
                    if (on) next.delete(index);
                    else next.add(index);
                    return next;
                  })
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {!tripId && trips.length > 0 ? (
        <Field label="Save to">
          <Select
            value={chosen}
            onValueChange={setChosen}
            placeholder="Choose a trip"
            options={trips.map(({ id, trip }) => ({ value: id, label: tripName(trip) }))}
          />
        </Field>
      ) : null}
      {!tripId && trips.length === 0 ? (
        <p className="text-muted-foreground">Plan a trip first, then save these places to it.</p>
      ) : (
        <Button className="self-start" onClick={save} disabled={!target || kept.length === 0}>
          Save to wishlist
        </Button>
      )}
    </Card>
  );
}

function Saved({ items }: { items: WishlistItem[] }) {
  const names = items.flatMap((item) => item.places?.map((place) => place.name) ?? [item.content]);
  return (
    <section aria-label="Saved for this trip" className="flex flex-col gap-2">
      <h3 className="text-subheading">Saved for this trip</h3>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {names.map((name, index) => (
          <li key={`${name}-${index}`} className="break-words">
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}
