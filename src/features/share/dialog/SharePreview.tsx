/** The plan as the link holds it: everything a recipient gets that the choices can change. */

import { ExternalLink } from '../../../components/ui/index.ts';
import { countLabel, formatTripDates, tripName } from '../../../lib/trip/labels.ts';
import { toPrintModel } from '../../../../shared/exports.ts';
import { formatMoney } from '../../../../shared/format.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import type { Activity, Itinerary } from '../../../../shared/schemas.ts';

function Stop({ stop, currency }: { stop: Activity; currency: string }) {
  const cost = [
    stop.estimatedCost > 0 ? `About ${formatMoney(stop.estimatedCost, currency)}` : '',
    stop.actualCost !== undefined ? `Paid ${formatMoney(stop.actualCost, currency)}` : '',
  ].filter(Boolean);
  const links = [
    ...(stop.priceDetail?.bookingLink ? [{ label: 'Booking', url: stop.priceDetail.bookingLink }] : []),
    ...(stop.links ?? []),
  ];
  return (
    <li className="flex gap-3 py-2">
      <span className="tabular w-11 shrink-0 text-xs leading-5 text-muted-foreground">{stop.time}</span>
      <div className="flex min-w-0 flex-col gap-0.5 break-words">
        <p className="font-semibold">{stop.title || 'Untitled stop'}</p>
        {stop.location ? <p className="text-muted-foreground">{stop.location}</p> : null}
        {cost.length > 0 ? <p className="text-muted-foreground">{cost.join(' · ')}</p> : null}
        {stop.priceDetail?.description ? (
          <p className="text-muted-foreground">{stop.priceDetail.description}</p>
        ) : null}
        {stop.description ? <p>{stop.description}</p> : null}
        {stop.tips?.map((tip, i) => (
          <p key={i}>Tip: {tip}</p>
        ))}
        {stop.why ? <p className="italic">Why: {stop.why}</p> : null}
        {stop.userNotes ? <p className="italic">Note: {stop.userNotes}</p> : null}
        {links.map((link) => (
          <p key={link.url}>
            <ExternalLink href={link.url}>{link.label}</ExternalLink>
          </p>
        ))}
      </div>
    </li>
  );
}

export function SharePreview({ trip, stayHidden }: { trip: Itinerary; stayHidden: boolean }) {
  const facts = [trip.destination, formatTripDates(trip), countLabel(trip.travelers ?? 1, 'traveler')].filter(
    Boolean,
  );
  const logistics = toPrintModel(trip).logistics;
  return (
    <div className="flex min-w-0 flex-col gap-3 break-words">
      <div>
        <h3 className="text-subheading">{tripName(trip)}</h3>
        <p className="text-caption text-muted-foreground">{facts.join(' · ')}</p>
      </div>
      {trip.totalBudget > 0 ? <p>Budget: {formatMoney(trip.totalBudget, trip.currency)}</p> : null}
      {trip.summary ? <p>{trip.summary}</p> : null}
      {trip.interests && trip.interests.length > 0 ? <p>Interests: {trip.interests.join(', ')}</p> : null}
      {trip.notes ? <p className="italic">Trip brief: {trip.notes}</p> : null}
      {logistics.length > 0 ? (
        <dl className="flex flex-col gap-1">
          {logistics.map(({ label, value }) => (
            <div key={label} className="flex gap-2">
              <dt className="w-20 shrink-0 font-semibold">{label}</dt>
              <dd className="min-w-0">
                {value}
                {label === 'Stay' && stayHidden ? (
                  <span className="text-muted-foreground"> (name and address left out)</span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {trip.days.map((day) => (
        <section key={day.dayNumber} className="flex min-w-0 flex-col">
          <h4 className="border-b border-border pb-1 font-semibold">
            Day {day.dayNumber} · {formatDate(day.date)}
            {day.title ? ` · ${day.title}` : ''}
          </h4>
          {day.city ? <p className="pt-1 font-medium">{day.city}</p> : null}
          {day.summary ? <p className="pt-1 text-muted-foreground">{day.summary}</p> : null}
          {day.activities.length > 0 ? (
            <ul className="flex flex-col divide-y divide-border">
              {day.activities.map((stop) => (
                <Stop key={stop.id} stop={stop} currency={trip.currency} />
              ))}
            </ul>
          ) : (
            <p className="py-2 text-muted-foreground">Nothing planned yet.</p>
          )}
        </section>
      ))}
    </div>
  );
}
