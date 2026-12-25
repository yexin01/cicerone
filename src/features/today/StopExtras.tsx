/** What a traveler needs at the door of a stop: booking, links, their own note and the address. */

import { Copy, Info, Navigation, Ticket } from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  ExternalLink,
  IconButton,
  buttonClass,
  toast,
} from '../../components/ui/index.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  activityMapPoint,
  activityMapsUrl,
  googleMapsDirectionsUrl,
  isSafeHttpUrl,
} from '../../../shared/links.ts';
import type { Activity, Itinerary, TransportOption } from '../../../shared/schemas.ts';
import { useTodayStore } from './store.ts';

/** Turn-by-turn from wherever the traveler is now; a map search where the stop was never located. */
export function DirectionsButton({
  trip,
  activity,
  city,
  mode,
  primary = false,
}: {
  trip: Itinerary;
  activity: Activity;
  city: string;
  mode?: TransportOption['mode'] | undefined;
  primary?: boolean;
}) {
  const point = activityMapPoint(activity, city);
  const url = point
    ? googleMapsDirectionsUrl({ destination: point, ...(mode ? { mode } : {}) })?.url
    : activityMapsUrl(activity, trip);
  if (!url) return null;
  const label = point ? 'Directions' : 'Find on map';
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${label} ${point ? 'to' : ':'} ${activity.title} (opens in a new tab)`.replace(' :', ':')}
      className={buttonClass({
        variant: primary ? 'primary' : 'outline',
        size: primary ? 'lg' : 'md',
        fullWidth: primary,
      })}
    >
      <Navigation aria-hidden="true" />
      {label}
    </a>
  );
}

export function DetailsButton({
  activity,
  date,
  size,
  variant = 'ghost',
  iconOnly = false,
}: {
  activity: Activity;
  date: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'ghost' | 'outline';
  /** In a row of actions, where there is no room for the word. */
  iconOnly?: boolean;
}) {
  const label = `Details for ${activity.title}`;
  const open = () =>
    useUiStore.getState().openDetails({
      activityId: activity.id,
      name: activity.title,
      forDate: date,
      ...(activity.place ? { place: activity.place } : {}),
    });
  return iconOnly ? (
    <IconButton label={label} variant={variant} size={size} onClick={open}>
      <Info aria-hidden="true" />
    </IconButton>
  ) : (
    <Button
      variant={variant}
      size={size}
      leadingIcon={<Info aria-hidden="true" />}
      aria-label={label}
      onClick={open}
    >
      Details
    </Button>
  );
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied.`);
  } catch {
    toast.error(`Could not copy. Select the ${what.toLowerCase()} and copy it by hand.`);
  }
}

const LINK_KINDS = new Set(['official', 'tickets', 'reservation', 'info']);

export function StopExtras({
  tripId,
  activity,
  booked,
}: {
  tripId: string;
  activity: Activity;
  booked: boolean;
}) {
  const links = [
    ...(activity.priceDetail?.bookingLink
      ? [{ url: activity.priceDetail.bookingLink, label: 'Tickets or booking' }]
      : []),
    ...(activity.links ?? []).filter((link) => LINK_KINDS.has(link.kind)),
  ].filter((link, i, all) => isSafeHttpUrl(link.url) && all.findIndex((l) => l.url === link.url) === i);
  const address = activity.location.trim();
  const note = activity.userNotes?.trim();
  const tips = activity.tips?.slice(0, 2) ?? [];

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {activity.bookingRequired ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge tone={booked ? 'success' : 'warning'} icon={<Ticket aria-hidden="true" />}>
            {booked ? 'Booked' : 'Booking needed'}
          </Badge>
          <Checkbox
            label="I have booked it"
            checked={booked}
            onCheckedChange={(on) => useTodayStore.getState().setBooked(tripId, activity.id, on)}
          />
        </div>
      ) : null}
      {links.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {links.map((link) => (
            <li key={link.url}>
              <ExternalLink href={link.url} showHost>
                {link.label}
              </ExternalLink>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? (
        <p className="rounded-md bg-muted px-3 py-2 break-words whitespace-pre-wrap">
          <span className="font-semibold">Your note: </span>
          {note}
        </p>
      ) : null}
      {tips.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
          {tips.map((tip) => (
            <li key={tip} className="break-words">
              {tip}
            </li>
          ))}
        </ul>
      ) : null}
      {address ? (
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 pt-1.5 break-words text-muted-foreground">{address}</p>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Copy aria-hidden="true" />}
            aria-label={`Copy the address of ${activity.title}`}
            onClick={() => void copy(address, 'Address')}
          >
            Copy
          </Button>
        </div>
      ) : null}
    </div>
  );
}
