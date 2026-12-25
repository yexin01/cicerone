// Walking-skeleton version: the planner workstream (U5a) replaces this file and keeps the props.
import { Plus, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import { Badge, Card, EmptyState, IconButton, LinkButton, toast } from '../../components/ui/index.ts';
import { useTripList, useTripsStore } from '../../lib/stores/trips.ts';
import { countLabel, formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { isTripHappeningToday } from '../../lib/trip/selectors.ts';
import { useNow } from '../../lib/hooks/useNow.ts';

export function TripsPage() {
  const trips = useTripList();
  const now = useNow();
  const list = useRef<HTMLDivElement>(null);
  const [removedAt, setRemovedAt] = useState<{ index: number } | null>(null);

  // Keep focus next to the card that was deleted.
  useLayoutEffect(() => {
    if (!removedAt) return;
    const links = list.current?.querySelectorAll<HTMLElement>('[data-trip-link]') ?? [];
    const next = links[Math.min(removedAt.index, links.length - 1)];
    if (next) next.focus();
    else list.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [removedAt]);

  const remove = (id: string, name: string, index: number) => {
    const { restore } = useTripsStore.getState().deleteTrip(id);
    setRemovedAt({ index });
    toast.success(`Deleted ${name}`, { action: { label: 'Undo', onClick: restore } });
  };

  return (
    <Page>
      <div ref={list} className="flex flex-col gap-6">
        <PageHeader
          title="My trips"
          description="Saved in this browser."
          actions={
            <LinkButton to="/plan" leadingIcon={<Plus aria-hidden="true" className="size-4" />}>
              New trip
            </LinkButton>
          }
        />
        {trips.length === 0 ? (
          <EmptyState
            title="No trips yet"
            description="Plan your first trip and it will be kept here."
            action={<LinkButton to="/plan">Plan a trip</LinkButton>}
          />
        ) : (
          <ul aria-label="Your trips" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {trips.map(({ id, trip }, index) => (
              <li key={id}>
                <Card interactive className="relative flex h-full items-start gap-2 p-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <h2 className="text-subheading break-words">
                      <Link href={`/trip/${id}`} data-trip-link="" className="after:absolute after:inset-0">
                        {tripName(trip)}
                      </Link>
                    </h2>
                    <p className="text-caption text-muted-foreground">
                      {[formatTripDates(trip), countLabel(trip.days.length, 'day')]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {isTripHappeningToday(trip, now) ? (
                      <Badge tone="accent" className="self-start">
                        Happening now
                      </Badge>
                    ) : null}
                  </div>
                  <IconButton
                    label={`Delete ${tripName(trip)}`}
                    className="relative z-10"
                    onClick={() => remove(id, tripName(trip), index)}
                  >
                    <Trash2 aria-hidden="true" />
                  </IconButton>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}
