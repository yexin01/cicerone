// Walking-skeleton version: the today workstream (U6) replaces this file and keeps the props.
import { ArrowLeft, Navigation } from 'lucide-react';
import { Page, PageHeader, Section } from '../../app/layout/Page.tsx';
import {
  Button,
  Card,
  EmptyState,
  ExternalLink,
  LinkButton,
  buttonClass,
} from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { tripName } from '../../lib/trip/labels.ts';
import {
  currentAndNextStop,
  dayForDate,
  destinationNow,
  isTripHappeningToday,
  tripDateRange,
  type Stop,
} from '../../lib/trip/selectors.ts';
import { diffDays, formatDate } from '../../../shared/engine/time.ts';
import { formatDuration } from '../../../shared/format.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

function openDetails(stop: Stop) {
  useUiStore.getState().openDetails({
    activityId: stop.activity.id,
    name: stop.activity.title,
    forDate: stop.date,
    ...(stop.activity.place ? { place: stop.activity.place } : {}),
  });
}

function Moment({ label, stop, trip }: { label: string; stop: Stop | undefined; trip: Itinerary }) {
  const url = stop ? activityMapsUrl(stop.activity, trip) : null;
  return (
    <Card as="section" aria-label={label} className="flex flex-col gap-2 p-4">
      <h2 className="eyebrow">{label}</h2>
      {stop ? (
        <>
          <p className="text-heading text-balance">{stop.activity.title}</p>
          <p className="text-sm text-muted-foreground">
            <span className="tabular">{stop.activity.time}</span> for{' '}
            {formatDuration(stop.activity.durationMinutes)}
            {stop.activity.location ? `, ${stop.activity.location}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            {url ? (
              <ExternalLink href={url} plain className={buttonClass({ size: 'md' })}>
                <Navigation aria-hidden="true" className="size-4" />
                Directions
              </ExternalLink>
            ) : null}
            <Button
              variant="outline"
              aria-label={`Details for ${stop.activity.title}`}
              onClick={() => openDetails(stop)}
            >
              Details
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {label === 'Now' ? 'Nothing planned at this moment.' : 'Nothing more is planned.'}
        </p>
      )}
    </Card>
  );
}

export function TodayPage({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const now = useNow();
  if (!trip) return null;
  const moment = destinationNow(trip, now);
  const range = tripDateRange(trip);
  const happening = isTripHappeningToday(trip, now);
  const { current, next } = currentAndNextStop(trip, moment);
  const today = dayForDate(trip, moment.date);
  const wait = range && moment.date < range.start ? diffDays(moment.date, range.start) : 0;

  return (
    <Page width="narrow">
      <PageHeader
        eyebrow={tripName(trip)}
        title="Today"
        description={`${formatDate(moment.date, undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${moment.time} local time`}
        actions={
          <LinkButton
            to={`/trip/${tripId}`}
            variant="outline"
            leadingIcon={<ArrowLeft aria-hidden="true" className="size-4" />}
          >
            Back to the plan
          </LinkButton>
        }
      />
      {!happening ? (
        <EmptyState
          title={
            wait > 0
              ? `Your trip starts in ${wait === 1 ? '1 day' : `${wait} days`}`
              : 'This trip is not on today'
          }
          description={
            range
              ? `It runs from ${formatDate(range.start)} to ${formatDate(range.end)}.`
              : 'It has no dates.'
          }
        />
      ) : (
        <>
          <Moment label="Now" stop={current} trip={trip} />
          <Moment label="Next" stop={next} trip={trip} />
          {today ? (
            <Section title="The rest of the day">
              <ol className="flex flex-col divide-y divide-border">
                {today.activities.map((activity) => (
                  <li key={activity.id} className="flex gap-3 py-2 text-sm">
                    <span className="tabular w-12 shrink-0 font-mono font-bold">{activity.time}</span>
                    <span>{activity.title}</span>
                  </li>
                ))}
              </ol>
            </Section>
          ) : null}
        </>
      )}
    </Page>
  );
}
