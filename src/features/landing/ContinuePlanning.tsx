import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { Section } from '../../app/layout/Page.tsx';
import { Badge, Card, LinkButton } from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useTripList, type TripListEntry } from '../../lib/stores/trips.ts';
import { formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { isTripHappeningToday } from '../../lib/trip/selectors.ts';
import { CoverCredit, TripCover } from '../trips/index.ts';

/** When the traveler last had something to do with a trip. */
const lastUsed = ({ trip, meta }: TripListEntry): string => {
  const edited = trip.updatedAt ?? meta.updatedAt;
  const opened = meta.lastOpenedAt ?? '';
  return opened > edited ? opened : edited;
};

/** A trip under way, then the ones used most recently. */
export function ContinuePlanning() {
  const trips = useTripList();
  const now = useNow();
  if (trips.length === 0) return null;
  const recent = trips
    .map((entry) => ({ entry, current: isTripHappeningToday(entry.trip, now) }))
    .sort(
      (a, b) => Number(b.current) - Number(a.current) || lastUsed(b.entry).localeCompare(lastUsed(a.entry)),
    )
    .slice(0, 3);
  return (
    <Section
      title="Continue planning"
      actions={
        <LinkButton
          to="/trips"
          variant="ghost"
          size="sm"
          className="-mb-1.5"
          trailingIcon={<ArrowRight aria-hidden="true" />}
        >
          All trips
        </LinkButton>
      }
    >
      <ul className="grid gap-3 sm:grid-cols-3">
        {recent.map(({ entry: { id, trip }, current }) => (
          <li key={id}>
            <Card interactive className="relative flex h-full overflow-hidden sm:flex-col">
              <TripCover
                destination={trip.destination}
                imageUrl={trip.coverImageUrl}
                className="w-24 sm:h-20 sm:w-full"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1 p-4">
                <Link href={`/trip/${id}`} className="font-semibold break-words after:absolute after:inset-0">
                  {tripName(trip)}
                </Link>
                <p className="text-caption text-muted-foreground">
                  {formatTripDates(trip) ?? trip.destination}
                </p>
                {current ? (
                  <Badge tone="accent" className="self-start">
                    Happening now
                  </Badge>
                ) : null}
                <CoverCredit
                  imageUrl={trip.coverImageUrl}
                  className="relative z-10 mt-auto self-start pt-1"
                />
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </Section>
  );
}
