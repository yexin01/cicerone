/** Stops of the plan that the map does not show, so that none goes missing without a word. */

import { ChevronDown, MapPinOff, Search } from 'lucide-react';
import { Button, ExternalLink, Popover, buttonClass, cn } from '../../components/ui/index.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { UnplacedStop } from './mapModel.ts';

export interface NotOnMapProps {
  trip: Itinerary;
  stops: UnplacedStop[];
  /** Positions of saved Google places are still being fetched. */
  lookingUp: boolean;
  readOnly: boolean;
  onFind: (stop: UnplacedStop) => void;
}

/** Stops that are a place somewhere can be searched for; blocked time cannot. */
const findable = (stop: UnplacedStop) => stop.reason === 'no-position' && stop.activity.type !== 'blocked';

export function NotOnMap({ trip, stops, lookingUp, readOnly, onFind }: NotOnMapProps) {
  if (stops.length === 0) return null;
  const google = stops.filter((stop) => stop.reason === 'google').length;
  const label = `${countLabel(stops.length, 'stop')} not on the map`;

  return (
    <Popover
      label="Stops not on the map"
      // It sits in a layer that lets the pointer through to the map.
      className="pointer-events-auto"
      side="bottom"
      align="start"
      trigger={
        <button
          type="button"
          className={cn(
            buttonClass({ variant: 'outline', size: 'sm' }),
            'touch-target pointer-events-auto bg-surface shadow-sm',
          )}
        >
          <MapPinOff aria-hidden="true" />
          {label}
          <ChevronDown aria-hidden="true" />
        </button>
      }
    >
      {(close) => (
        <>
          {lookingUp ? (
            <p role="status" className="mb-2 text-caption text-muted-foreground">
              Looking up positions…
            </p>
          ) : null}
          {google > 0 ? (
            <p className="mb-2 text-caption text-muted-foreground">
              Places from Google can only be drawn on a Google map.
            </p>
          ) : null}
          <ul className="flex max-h-60 flex-col gap-3 overflow-y-auto">
            {stops.map((stop) => {
              const url = activityMapsUrl(stop.activity, trip);
              return (
                <li key={stop.activityId}>
                  <p className="font-medium break-words">{stop.title}</p>
                  <p className="text-caption text-muted-foreground">
                    Day {stop.dayNumber}, stop {stop.number}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {!readOnly && findable(stop) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="touch-target"
                        leadingIcon={<Search aria-hidden="true" />}
                        aria-label={`Find this place: ${stop.title}`}
                        onClick={() => {
                          close();
                          onFind(stop);
                        }}
                      >
                        Find this place
                      </Button>
                    ) : null}
                    {url ? (
                      <ExternalLink
                        href={url}
                        showHost={false}
                        className="touch-target inline-flex items-center"
                      >
                        Google Maps<span className="sr-only">: {stop.title}</span>
                      </ExternalLink>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Popover>
  );
}
