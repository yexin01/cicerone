/** Our own card for a place's details, built from what the server sent and crediting its sources. */

import { Accessibility, Clock, Globe, MapPin, Phone } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, Callout, Collapsible, ExternalLink } from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { checkOpen, describeHoursForDate } from '../../../shared/engine/hours.ts';
import {
  addDays,
  formatDate,
  nowTimeInTimeZone,
  parseTime,
  todayInTimeZone,
} from '../../../shared/engine/time.ts';
import type { OpeningHours, PlaceDetails } from '../../../shared/schemas.ts';
import { PhotoStrip } from './PlacePhotos.tsx';
import { Rating, StatusBadge } from './PlaceBadges.tsx';
import { priceLevelLabel, sourcesOf } from './placeFacts.ts';

/** Open or closed right now, by the server's word or by the hours on the place's own clock. */
function openNowOf(details: PlaceDetails, timeZone: string | undefined, now: Date): boolean | undefined {
  if (details.openNow !== undefined) return details.openNow;
  if (!timeZone || !details.openingHours) return undefined;
  const minutes = parseTime(nowTimeInTimeZone(timeZone, now));
  const { status } = checkOpen(details.openingHours, todayInTimeZone(timeZone, now), minutes, 0);
  return status === 'unknown' ? undefined : status === 'open';
}

/** What the place is, at a glance. */
export function PlaceHeadline({
  details,
  timeZone,
}: {
  details: PlaceDetails;
  timeZone: string | undefined;
}) {
  const now = useNow();
  const photos = details.photos?.length ? details.photos : details.photo ? [details.photo] : [];
  const price = priceLevelLabel(details.priceLevel);
  const openNow = openNowOf(details, details.timeZone ?? timeZone, now);
  const closedForGood = details.businessStatus === 'closed_permanently';
  return (
    <div className="flex flex-col gap-3">
      {closedForGood ? (
        <Callout tone="danger" title="This place is permanently closed">
          Pick something else for this part of the day.
        </Callout>
      ) : null}
      {photos.length > 0 ? <PhotoStrip photos={photos} name={details.name} /> : null}
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
        {details.primaryTypeLabel ? <span>{details.primaryTypeLabel}</span> : null}
        {details.rating === undefined ? null : (
          <Rating rating={details.rating} count={details.userRatingCount} />
        )}
        {price ? <span>{price}</span> : null}
        <StatusBadge place={{ openNow, businessStatus: details.businessStatus }} />
      </p>
    </div>
  );
}

// any week works for naming weekdays; this one starts on a Monday
const WEEK = Array.from({ length: 7 }, (_, index) => addDays('2024-01-01', index));

function weekLines(hours: OpeningHours): string[] {
  if (hours.weekdayDescriptions?.length) return hours.weekdayDescriptions;
  return WEEK.map(
    (date) => `${formatDate(date, 'en', { weekday: 'long' })}: ${describeHoursForDate(hours, date)}`,
  );
}

function Hours({ hours, date, today }: { hours: OpeningHours; date?: string; today?: string }) {
  const shown = date ?? today;
  return (
    <div className="flex min-w-0 flex-col">
      {shown ? (
        <p>
          <span className="font-semibold">
            {date ? formatDate(date) : `Today, ${formatDate(shown, undefined, { weekday: 'long' })}`}:{' '}
          </span>
          <span className="tabular">{describeHoursForDate(hours, shown)}</span>
        </p>
      ) : null}
      <Collapsible title="All opening hours" triggerClassName="text-caption text-primary">
        <ul className="tabular flex flex-col gap-0.5 text-caption">
          {weekLines(hours).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Collapsible>
    </div>
  );
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground [&>svg]:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

const ACCESS = {
  wheelchairAccessibleEntrance: 'entrance',
  wheelchairAccessibleSeating: 'seating',
  wheelchairAccessibleRestroom: 'restroom',
  wheelchairAccessibleParking: 'parking',
} as const;

function accessibilityNotes(access: PlaceDetails['accessibility']): string[] {
  return (Object.keys(ACCESS) as (keyof typeof ACCESS)[]).flatMap((key) => {
    const value = access?.[key];
    if (value === undefined) return [];
    return value ? `Wheelchair accessible ${ACCESS[key]}` : `No wheelchair accessible ${ACCESS[key]}`;
  });
}

/** "servesVegetarianFood" reads "Serves vegetarian food". */
function attributeLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function checkedLabel(updatedAt: number, now: Date): string {
  const minutes = Math.floor((now.getTime() - updatedAt) / 60_000);
  if (minutes < 1) return 'Checked just now';
  return minutes === 1 ? 'Checked 1 minute ago' : `Checked ${minutes} minutes ago`;
}

/** Everything else: hours, how to reach them, access, words about the place and its sources. */
export function PlaceFacts({
  details,
  date,
  timeZone,
  updatedAt,
  alreadySaid,
}: {
  details: PlaceDetails;
  /** What the stop already says about itself, so it is not said twice. */
  alreadySaid?: string | undefined;
  /** The planned date, when the place is a stop. */
  date: string | undefined;
  timeZone: string | undefined;
  updatedAt: number;
}) {
  const now = useNow(30_000);
  const zone = details.timeZone ?? timeZone;
  const access = accessibilityNotes(details.accessibility);
  const attributes = Object.entries(details.attributes ?? {}).filter(([, value]) => value);
  const words = details.blurb ?? details.editorialSummary;
  const about = words?.trim() === alreadySaid?.trim() ? undefined : words;
  const fromWikipedia = details.wikipediaUrl !== undefined;
  const sources = sourcesOf(details);

  return (
    <div className="flex flex-col gap-4">
      {about && !fromWikipedia ? <p>{about}</p> : null}

      <div className="flex flex-col gap-2.5">
        <Fact icon={<Clock />}>
          {details.openingHours ? (
            <Hours
              hours={details.openingHours}
              {...(date ? { date } : {})}
              {...(zone ? { today: todayInTimeZone(zone, now) } : {})}
            />
          ) : (
            <span className="text-muted-foreground">Opening hours unknown</span>
          )}
        </Fact>
        {details.address ? <Fact icon={<MapPin />}>{details.address}</Fact> : null}
        {details.phone ? (
          <Fact icon={<Phone />}>
            <a
              href={`tel:${details.phone.replace(/[^+\d]/g, '')}`}
              className="tabular rounded-sm text-primary underline"
            >
              {details.phone}
            </a>
          </Fact>
        ) : null}
        {details.websiteUri ? (
          <Fact icon={<Globe />}>
            <ExternalLink href={details.websiteUri}>Website</ExternalLink>
          </Fact>
        ) : null}
        {access.length > 0 ? (
          <Fact icon={<Accessibility />}>
            <ul aria-label="Accessibility" className="flex flex-col gap-0.5">
              {access.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </Fact>
        ) : null}
      </div>

      {attributes.length > 0 ? (
        <ul aria-label="Good to know" className="flex flex-wrap gap-1.5">
          {attributes.map(([key]) => (
            <li key={key}>
              <Badge variant="outline">{attributeLabel(key)}</Badge>
            </li>
          ))}
        </ul>
      ) : null}

      {/* A generated summary may only be shown with its label and a way to report it. */}
      {details.reviewSummary && details.reviewSummaryFlagUri ? (
        <section aria-label="Summary of reviews" className="flex flex-col gap-1">
          <h3 className="font-semibold">Summary of reviews</h3>
          <p>{details.reviewSummary}</p>
          <p className="text-xs text-muted-foreground">
            Generated from reviews.{' '}
            <ExternalLink href={details.reviewSummaryFlagUri} showHost={false}>
              Report
            </ExternalLink>
          </p>
        </section>
      ) : null}

      {fromWikipedia ? (
        <section aria-label="From Wikipedia" className="flex flex-col gap-1">
          <h3 className="font-semibold">From Wikipedia</h3>
          {about ? <p>{about}</p> : null}
          <p className="text-caption">
            <ExternalLink href={details.wikipediaUrl} showHost={false}>
              Read more on Wikipedia
            </ExternalLink>
          </p>
        </section>
      ) : null}

      <p className="border-t border-border pt-3 text-xs text-muted-foreground">
        {sources.length > 0 ? `${sources.join(' · ')} · ` : ''}
        {checkedLabel(updatedAt, now)}
      </p>
    </div>
  );
}
