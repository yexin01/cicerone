import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { Section } from '../../app/layout/Page.tsx';
import { Badge, Card, LinkButton } from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useTripList, type TripListEntry } from '../../lib/stores/trips.ts';
import { formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { CoverCredit, phaseOf, TripCover } from '../trips/index.ts';

/** When the traveler last had something to do with a trip. */
const lastUsed = ({ trip, meta }: TripListEntry): string => {
  const edited = trip.updatedAt ?? meta.updatedAt;
  const opened = meta.lastOpenedAt ?? '';
  return opened > edited ? opened : edited;
};

/** A trip under way, then the ones used most recently. Trips that are over only when there are no others. */
export function ContinuePlanning() {
  const trips = useTripList();
  const now = useNow();
  if (trips.length === 0) return null;
  const all = trips.map((entry) => ({ entry, phase: phaseOf(entry, now) }));
  const ahead = all.filter(({ phase }) => phase !== 'past');
  const recent = (ahead.length > 0 ? ahead : all)
    .toSorted(
      (a, b) =>
        Number(b.phase === 'ongoing') - Number(a.phase === 'ongoing') ||
        lastUsed(b.entry).localeCompare(lastUsed(a.entry)),
    )
    .slice(0, 3);
  return (
    <Section
      title={ahead.length > 0 ? 'Continue planning' : 'Your last trips'}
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
        {recent.map(({ entry: { id, trip }, phase }) => (
          <li key={id} className="min-w-0">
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
                {phase === 'ongoing' ? (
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
