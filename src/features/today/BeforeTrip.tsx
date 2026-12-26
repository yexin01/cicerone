/** Before the trip: how long to go, the first day, and what still needs doing. */

import { CalendarClock, CircleCheck, CircleDashed, HardDriveDownload, Luggage, Ticket } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { Card, Checkbox, ExternalLink } from '../../components/ui/index.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { useBriefStatus } from '../brief/index.ts';
import { markBooked } from './actions.ts';

function Item({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 py-3">
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-5">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className="text-base font-semibold">{title}</h3>
        {children}
      </div>
    </li>
  );
}

const bookingLink = (activity: Activity): string | undefined =>
  [
    activity.priceDetail?.bookingLink,
    ...(activity.links ?? [])
      .filter((l) => l.kind === 'tickets' || l.kind === 'reservation' || l.kind === 'official')
      .map((l) => l.url),
  ].find((url): url is string => isSafeHttpUrl(url));

export function BeforeTrip({
  tripId,
  trip,
  daysUntil,
  booked,
}: {
  tripId: string;
  trip: Itinerary;
  daysUntil: number;
  booked: ReadonlySet<string>;
}) {
  const briefing = useBriefStatus(tripId);
  const toBook = trip.days.flatMap((day) =>
    day.activities.filter((a) => a.bookingRequired).map((activity) => ({ activity, date: day.date })),
  );
  const doneBooking = toBook.filter((b) => booked.has(b.activity.id)).length;
  const first = [...trip.days].sort((a, b) => a.date.localeCompare(b.date))[0];
  const offlineReady = 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null;
  const openBriefing = () => useUiStore.getState().openPanel('brief');

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex items-center gap-4 p-5">
        <CalendarClock aria-hidden="true" className="size-10 shrink-0 text-primary" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-title">Your trip starts in {countLabel(daysUntil, 'day')}</h2>
          {first ? (
            <p className="text-muted-foreground">
              {formatDate(first.date, undefined, { weekday: 'long', day: 'numeric', month: 'long' })} in{' '}
              {first.city ?? trip.destination}
            </p>
          ) : null}
        </div>
      </Card>

      <section aria-labelledby="before-you-go" className="flex flex-col">
        <h2 id="before-you-go" className="border-b border-border pb-2">
          Before you go
        </h2>
        <ul className="flex flex-col divide-y divide-border">
          <Item
            icon={briefing.savedAt ? <CircleCheck className="text-success" /> : <CircleDashed />}
            title="Read the briefing"
          >
            <p className="text-sm text-muted-foreground">
              {briefing.savedAt
                ? 'Saved on this device, so you can read it without a connection.'
                : 'Entry rules, money, plugs, holidays and useful phrases.'}
            </p>
            <Link
              href={`/trip/${tripId}`}
              onClick={openBriefing}
              className="touch-target self-start font-semibold text-primary underline"
            >
              Open the briefing
            </Link>
          </Item>

          <Item
            icon={<Ticket />}
            title={toBook.length === 0 ? 'Bookings' : `Bookings (${doneBooking} of ${toBook.length} made)`}
          >
            {toBook.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing on your plan is marked as needing a booking.
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Tick what you have booked: it then keeps its time when the plan changes.
                </p>
                <ul className="flex flex-col gap-2">
                  {toBook.map(({ activity, date }) => {
                    const url = bookingLink(activity);
                    return (
                      <li key={activity.id} className="flex flex-col gap-0.5">
                        <Checkbox
                          label={activity.title}
                          description={`${formatDate(date)} at ${activity.time}`}
                          checked={booked.has(activity.id)}
                          onCheckedChange={(on) => markBooked(tripId, activity, on)}
                        />
                        {url ? (
                          <ExternalLink href={url} className="pl-8 text-sm">
                            Book {activity.title}
                          </ExternalLink>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </Item>

          <Item
            icon={<Luggage />}
            title={briefing.total > 0 ? `Packing (${briefing.packed} of ${briefing.total})` : 'Packing'}
          >
            <p className="text-sm text-muted-foreground">
              {briefing.total > 0
                ? 'Your checklist is in the briefing.'
                : 'Start a packing list in the briefing.'}
            </p>
            <Link
              href={`/trip/${tripId}`}
              onClick={openBriefing}
              className="touch-target self-start font-semibold text-primary underline"
            >
              Open the packing list
            </Link>
          </Item>

          <Item
            icon={offlineReady ? <CircleCheck className="text-success" /> : <HardDriveDownload />}
            title="Offline copy"
          >
            <p className="text-sm text-muted-foreground">
              {offlineReady
                ? 'Your plan and this app are kept on this device: Today works without a connection.'
                : 'Your plan is kept on this device. Open Cicerone once more while online so the app also starts without a connection.'}
            </p>
          </Item>
        </ul>
      </section>

      {first && first.activities.length > 0 ? (
        <section aria-labelledby="first-day" className="flex flex-col gap-2">
          <h2 id="first-day" className="border-b border-border pb-2">
            Your first day
          </h2>
          <ul className="flex flex-col gap-1.5">
            {first.activities.map((activity) => (
              <li key={activity.id} className="flex gap-3">
                <span className="tabular w-12 shrink-0 text-muted-foreground">{activity.time}</span>
                <span className="min-w-0 break-words">{activity.title}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
