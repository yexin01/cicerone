/** What can be done with a place: get there, open it elsewhere, plan with it, ask about it. */

import { CalendarDays, ChevronDown, MapPin, MessageCircle, Navigation, Plus, Repeat } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, ExternalLink, Menu, MenuItem, buttonClass } from '../../components/ui/index.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { googleMapsDirectionsUrl, googleMapsPlaceUrl } from '../../../shared/links.ts';
import type { MapPoint } from '../../../shared/links.ts';
import type { DayPlan } from '../../../shared/schemas.ts';

/** One button when there is one day to choose, else a menu of days. */
export function DayButton({
  label,
  days,
  icon,
  onPick,
}: {
  /** The verb, e.g. "Add to day" or "Move to day". */
  label: string;
  days: readonly DayPlan[];
  icon: ReactNode;
  onPick: (dayNumber: number) => void;
}) {
  const [only, ...others] = days;
  if (!only) return null;
  if (others.length === 0) {
    return (
      <Button variant="outline" size="sm" leadingIcon={icon} onClick={() => onPick(only.dayNumber)}>
        {label} {only.dayNumber}
      </Button>
    );
  }
  return (
    <Menu
      label={label}
      trigger={
        <Button
          variant="outline"
          size="sm"
          leadingIcon={icon}
          trailingIcon={<ChevronDown aria-hidden="true" />}
        >
          {label}
        </Button>
      }
    >
      {days.map((day) => (
        <MenuItem key={day.dayNumber} onSelect={() => onPick(day.dayNumber)}>
          Day {day.dayNumber} · {formatDate(day.date)}
        </MenuItem>
      ))}
    </Menu>
  );
}

export interface PlaceActionsProps {
  /** The place as a point for map links; `name` is what a map would search for. */
  point: MapPoint;
  /** Days the place can be added to, for a place that is not a stop yet. */
  addTo?: { days: readonly DayPlan[]; onPick: (dayNumber: number) => void } | undefined;
  /** Other days the stop can be moved to. */
  moveTo?: { days: readonly DayPlan[]; onPick: (dayNumber: number) => void } | undefined;
  onFindAlternatives?: (() => void) | undefined;
  onAsk?: (() => void) | undefined;
}

export function PlaceActions({ point, addTo, moveTo, onFindAlternatives, onAsk }: PlaceActionsProps) {
  const directions = googleMapsDirectionsUrl({ destination: point });
  const maps = googleMapsPlaceUrl({
    name: point.name ?? '',
    ...(point.coordinates ? { coordinates: point.coordinates } : {}),
    ...(point.placeId ? { placeId: point.placeId } : {}),
  });
  return (
    <div role="group" aria-label="Actions" className="flex flex-wrap gap-2">
      {addTo ? <DayButton label="Add to day" icon={<Plus aria-hidden="true" />} {...addTo} /> : null}
      {directions ? (
        <ExternalLink href={directions.url} showHost={false} plain className={buttonClass({ size: 'sm' })}>
          <Navigation aria-hidden="true" />
          Directions
        </ExternalLink>
      ) : null}
      <ExternalLink
        href={maps}
        showHost={false}
        plain
        className={buttonClass({ variant: 'outline', size: 'sm' })}
      >
        <MapPin aria-hidden="true" />
        Open in Google Maps
      </ExternalLink>
      {moveTo ? (
        <DayButton label="Move to day" icon={<CalendarDays aria-hidden="true" />} {...moveTo} />
      ) : null}
      {onFindAlternatives ? (
        <Button
          variant="outline"
          size="sm"
          leadingIcon={<Repeat aria-hidden="true" />}
          onClick={onFindAlternatives}
        >
          Find alternatives
        </Button>
      ) : null}
      {onAsk ? (
        <Button
          variant="outline"
          size="sm"
          leadingIcon={<MessageCircle aria-hidden="true" />}
          onClick={onAsk}
        >
          Ask Cicerone
        </Button>
      ) : null}
    </div>
  );
}
