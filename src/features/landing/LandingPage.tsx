// Walking-skeleton version: the planner workstream (U5a) replaces this file and keeps the props.
import { ArrowRight, CalendarDays, Sparkles } from 'lucide-react';
import { Link } from 'wouter';
import { Page, PageHeader, Section } from '../../app/layout/Page.tsx';
import { Callout, Card, LinkButton } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTripList } from '../../lib/stores/trips.ts';
import { formatTripDates, tripName } from '../../lib/trip/labels.ts';

export function LandingPage() {
  const recent = useTripList().slice(0, 3);
  const { mode, status } = useCapabilities();
  return (
    <Page>
      <PageHeader
        eyebrow="Cicerone"
        title="Plan a trip you can actually take"
        description="Say where and when. Every stop is checked against real places, opening hours and travel times, and the plan stays yours to change."
        actions={
          <>
            <LinkButton to="/plan" size="lg" leadingIcon={<Sparkles aria-hidden="true" className="size-4" />}>
              Plan a trip
            </LinkButton>
            <LinkButton
              to="/trips"
              size="lg"
              variant="outline"
              leadingIcon={<CalendarDays aria-hidden="true" className="size-4" />}
            >
              My trips
            </LinkButton>
          </>
        }
      />
      {status === 'ready' && mode === 'demo' ? (
        <Callout tone="info" title="You are trying the demo">
          Places, routes and weather are made up for demonstration. Nothing here is looked up live.
        </Callout>
      ) : null}
      {recent.length > 0 ? (
        <Section title="Continue planning">
          <ul className="grid gap-3 sm:grid-cols-3">
            {recent.map(({ id, trip }) => (
              <li key={id}>
                <Card interactive className="relative flex h-full flex-col gap-1 p-4">
                  <Link
                    href={`/trip/${id}`}
                    className="flex items-start justify-between gap-2 font-semibold text-balance after:absolute after:inset-0"
                  >
                    {tripName(trip)}
                    <ArrowRight aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  </Link>
                  <p className="text-caption text-muted-foreground">
                    {formatTripDates(trip) ?? trip.destination}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </Page>
  );
}
