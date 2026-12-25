/**
 * Everything the map shows, as a list: for screen readers, for anyone who prefers reading, and as
 * the whole view when no map can be drawn.
 */

import { MapPinOff } from 'lucide-react';
import { ExternalLink, cn, dayColor } from '../../components/ui/index.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { isStopPin, type MapPin } from './mapModel.ts';
import { placeMapsUrl } from './placeText.ts';

export interface PlaceListProps {
  trip: Itinerary;
  /** `null` = all days. */
  dayNumber: number | null;
  /** What the map draws; anything else is marked as not on it. */
  pins: MapPin[];
  /** Absent when there is no map: items are then not buttons that point at it. */
  onShow?: (pin: MapPin) => void;
  onDetails: (activity: Activity) => void;
}

const rowClass = 'flex items-center gap-2 py-1';
const nameClass = 'min-h-11 min-w-0 flex-1 rounded-md px-2 py-1 text-left break-words';
const linkClass = 'touch-target inline-flex shrink-0 items-center justify-center px-1 text-caption';

function Marker({ children, color }: { children: string; color?: number }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'tabular grid size-7 shrink-0 place-items-center rounded-full text-caption font-bold',
        color ? 'text-white' : 'border border-border-strong text-muted-foreground',
      )}
      style={color ? { backgroundColor: dayColor(color).bg } : undefined}
    >
      {children}
    </span>
  );
}

export function PlaceList({ trip, dayNumber, pins, onShow, onDetails }: PlaceListProps) {
  const onMap = new Map(pins.map((pin) => [pin.key, pin]));
  const days = dayNumber === null ? trip.days : trip.days.filter((d) => d.dayNumber === dayNumber);
  const others = pins.filter((pin) => !isStopPin(pin));

  return (
    <div className="flex flex-col gap-4">
      {days.map((day) => (
        <section key={day.dayNumber} aria-label={`Day ${day.dayNumber} places`}>
          <h3 className="eyebrow text-muted-foreground">Day {day.dayNumber}</h3>
          {day.activities.length === 0 ? (
            <p className="py-2 text-muted-foreground">No stops yet.</p>
          ) : (
            <ol>
              {day.activities.map((activity, index) => {
                const pin = onMap.get(activity.id);
                const url = activityMapsUrl(activity, trip);
                const text = (
                  <>
                    <span className="block font-medium">{activity.title}</span>
                    <span className="block text-caption text-muted-foreground">
                      {activity.time}
                      {onShow && !pin ? ' · not on the map' : ''}
                    </span>
                  </>
                );
                return (
                  <li key={activity.id} className={rowClass}>
                    <Marker color={pin || !onShow ? day.dayNumber : undefined}>{String(index + 1)}</Marker>
                    {onShow && pin ? (
                      <button
                        type="button"
                        className={cn(nameClass, 'hover:bg-muted')}
                        onClick={() => onShow(pin)}
                      >
                        {text}
                      </button>
                    ) : onShow ? (
                      <span className={nameClass}>{text}</span>
                    ) : (
                      <button
                        type="button"
                        className={cn(nameClass, 'hover:bg-muted')}
                        onClick={() => onDetails(activity)}
                      >
                        {text}
                      </button>
                    )}
                    {url ? (
                      <ExternalLink href={url} showHost={false} plain className={linkClass}>
                        Maps<span className="sr-only">: {activity.title}</span>
                      </ExternalLink>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      ))}
      {others.length > 0 ? (
        <section aria-label="Other places">
          <h3 className="eyebrow text-muted-foreground">Other places</h3>
          <ul>
            {others.map((pin) => (
              <li key={pin.key} className={rowClass}>
                <Marker>•</Marker>
                {onShow ? (
                  <button
                    type="button"
                    className={cn(nameClass, 'hover:bg-muted')}
                    onClick={() => onShow(pin)}
                  >
                    {pin.name}
                  </button>
                ) : (
                  <span className={nameClass}>{pin.name}</span>
                )}
                <ExternalLink
                  href={placeMapsUrl({
                    name: pin.title,
                    at: pin.at,
                    ref:
                      pin.kind === 'preview' ? pin.place : pin.kind === 'saved' ? pin.saved.place : undefined,
                  })}
                  showHost={false}
                  plain
                  className={linkClass}
                >
                  Maps<span className="sr-only">: {pin.title}</span>
                </ExternalLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function NothingToShow({ hasStops }: { hasStops: boolean }) {
  return (
    <div className="pointer-events-auto max-w-xs rounded-xl border border-border bg-surface-raised p-4 text-center shadow-md">
      <MapPinOff aria-hidden="true" className="mx-auto size-6 text-muted-foreground" />
      <p className="mt-2 font-semibold">Nothing to show on the map yet</p>
      <p className="mt-1 text-caption text-muted-foreground">
        {hasStops
          ? 'None of these stops has a position. Find them from the notice above.'
          : 'Add stops to your plan and they appear here.'}
      </p>
    </div>
  );
}
