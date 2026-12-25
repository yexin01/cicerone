import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { Section } from '../../app/layout/Page.tsx';
import { Badge, Card, LinkButton } from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useTripList } from '../../lib/stores/trips.ts';
import { formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { isTripHappeningToday } from '../../lib/trip/selectors.ts';
import { TripCover } from '../trips/index.ts';

/** The trips opened most recently, for someone who has been here before. */
export function ContinuePlanning() {
  const trips = useTripList();
  const now = useNow();
  if (trips.length === 0) return null;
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
        {trips.slice(0, 3).map(({ id, trip }) => (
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
                {isTripHappeningToday(trip, now) ? (
                  <Badge tone="accent" className="self-start">
                    Happening now
                  </Badge>
                ) : null}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </Section>
  );
}
