/** What depends on when you go: entry rules, weather, holidays and what is on. */

import { CalendarPlus, Check } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Callout, ExternalLink, Menu, MenuItem } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { countLabel, formatTripDates } from '../../lib/trip/labels.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { DestinationBrief, Itinerary, TripEvent } from '../../../shared/schemas.ts';
import { applyChange } from '../today/actions.ts';
import { DayWeather } from '../trip-tools/index.ts';
import { Lines, Section } from './Section.tsx';
import { eventActivity, eventDays, holidayImpacts, plannedOn } from './tripDates.ts';

/** Weather rows shown before the rest is asked for. */
const DAYS_SHOWN = 7;

const heading = 'eyebrow text-muted-foreground';

/** Whether a note already sends the reader to the authorities, so that it is not said twice. */
const pointsToOfficialSources = (note: string | undefined) =>
  note !== undefined &&
  /\b(official|government|embassy|consulate)\b/i.test(note) &&
  /\b(check|confirm|verify|consult)\b/i.test(note);

function Weather({ tripId, trip }: { tripId: string; trip: Itinerary }) {
  const [all, setAll] = useState(false);
  const credit = useCapabilities().attributions.filter((line) => /weather/i.test(line));
  const days = all ? trip.days : trip.days.slice(0, DAYS_SHOWN);
  if (days.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className={heading}>Weather</h4>
      <ul className="flex flex-col divide-y divide-border">
        {days.map((day) => (
          <li
            key={day.dayNumber}
            className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 py-1"
          >
            <span>{formatDate(day.date)}</span>
            <DayWeather tripId={tripId} dayNumber={day.dayNumber} compact />
          </li>
        ))}
      </ul>
      {trip.days.length > DAYS_SHOWN ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer days' : `Show all ${countLabel(trip.days.length, 'day')}`}
        </Button>
      ) : null}
      {credit.length > 0 ? <p className="text-caption text-muted-foreground">{credit.join(' · ')}</p> : null}
    </div>
  );
}

function Holidays({ trip, brief }: { trip: Itinerary; brief: DestinationBrief }) {
  const impacts = holidayImpacts(trip, brief.holidays);
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className={heading}>Public holidays</h4>
      {impacts.length === 0 ? (
        <p className="text-muted-foreground">
          {brief.holidays
            ? `No public holidays${brief.otherCountries && brief.countryName ? ` in ${brief.countryName}` : ''} on your dates.`
            : 'Public holidays could not be checked. Look them up before you go: shops, banks and museums can be closed.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {impacts.map((holiday) => (
            <li
              key={`${holiday.date} ${holiday.name}`}
              className="rounded-lg border border-warning/40 bg-warning-subtle p-2.5"
            >
              <p className="font-semibold">
                {formatDate(holiday.date)}: {holiday.name}
              </p>
              {holiday.localName ? <p className="text-caption">{holiday.localName}</p> : null}
              <p className="text-caption">
                {holiday.stops.length > 0
                  ? `Day ${holiday.dayNumber}: check that ${holiday.stops.slice(0, 3).join(', ')}${
                      holiday.stops.length > 3
                        ? ` and ${countLabel(holiday.stops.length - 3, 'other stop')}`
                        : ''
                    } will be open.`
                  : 'Some places may be closed or busier than usual.'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function eventWhen(event: TripEvent): string {
  if (!event.date) return 'Date to be confirmed';
  return event.endDate && event.endDate !== event.date
    ? `${formatDate(event.date)} to ${formatDate(event.endDate)}`
    : formatDate(event.date);
}

function AddEvent({ tripId, trip, event }: { tripId: string; trip: Itinerary; event: TripEvent }) {
  const on = plannedOn(trip, event);
  if (on !== undefined) {
    return (
      <p className="flex items-center gap-1.5 text-caption font-semibold text-success">
        <Check aria-hidden="true" className="size-4" />
        On your plan, day {on}
      </p>
    );
  }
  const days = eventDays(trip, event);
  if (days.length === 0) return null;
  const add = (dayNumber: number) =>
    applyChange(
      tripId,
      [{ op: 'add_activity', dayNumber, activity: eventActivity(event) }],
      'Add an event',
      `Added ${event.name} to day ${dayNumber}.`,
    );
  const button = (onClick?: () => void) => (
    <Button
      variant="outline"
      size="sm"
      leadingIcon={<CalendarPlus aria-hidden="true" />}
      aria-label={`Add to itinerary: ${event.name}`}
      onClick={onClick}
    >
      Add to itinerary
    </Button>
  );
  return days.length === 1 ? (
    button(() => add(days[0]!.dayNumber))
  ) : (
    <Menu label={`Which day for ${event.name}`} trigger={button()}>
      {days.map((day) => (
        <MenuItem key={day.dayNumber} onSelect={() => add(day.dayNumber)}>
          Day {day.dayNumber}, {formatDate(day.date)}
        </MenuItem>
      ))}
    </Menu>
  );
}

function Events({
  tripId,
  trip,
  brief,
  readOnly,
}: {
  tripId: string;
  trip: Itinerary;
  brief: DestinationBrief;
  readOnly: boolean;
}) {
  const capabilities = useCapabilities();
  const events = brief.events ?? [];
  // without a listing to ask, "none found" would be news of a search that never took place
  if (events.length === 0 && !(capabilities.status === 'ready' && capabilities.events)) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className={heading}>What is on</h4>
      {events.length === 0 ? (
        <p className="text-muted-foreground">
          {brief.events ? 'No events found for your dates.' : 'Events could not be checked this time.'}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {events.map((event) => (
            <li
              key={`${event.name} ${event.date ?? ''} ${event.venue ?? ''}`}
              className="flex flex-col items-start gap-1 py-2.5"
            >
              <p className="font-semibold break-words">{event.name}</p>
              <p className="text-caption text-muted-foreground">
                {[eventWhen(event), event.venue].filter(Boolean).join(' · ')}
              </p>
              {event.category ? <Badge>{event.category}</Badge> : null}
              {event.description ? <p className="line-clamp-3">{event.description}</p> : null}
              {event.url ? (
                <ExternalLink href={event.url} showHost className="text-caption">
                  Event page<span className="sr-only"> for {event.name}</span>
                </ExternalLink>
              ) : null}
              {readOnly ? null : <AddEvent tripId={tripId} trip={trip} event={event} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function YourDates({
  id,
  tripId,
  trip,
  brief,
  pending,
  readOnly,
}: {
  id: string;
  tripId: string;
  trip: Itinerary;
  brief: DestinationBrief | undefined;
  pending: boolean;
  readOnly: boolean;
}) {
  const dates = formatTripDates(trip);
  return (
    <Section
      id={id}
      title="For your dates"
      aside={dates ? <span className="text-caption text-muted-foreground">{dates}</span> : null}
    >
      {brief ? (
        <Callout tone="warning" title="Entry and visas">
          {brief.entryNote ? <p>{brief.entryNote}</p> : null}
          {pointsToOfficialSources(brief.entryNote) ? null : (
            <p>Rules depend on your passport. Check official sources before you travel.</p>
          )}
        </Callout>
      ) : null}
      <Weather tripId={tripId} trip={trip} />
      {pending ? <Lines label="Looking up holidays and events" /> : null}
      {brief ? (
        <>
          <Holidays trip={trip} brief={brief} />
          <Events tripId={tripId} trip={trip} brief={brief} readOnly={readOnly} />
        </>
      ) : null}
    </Section>
  );
}
