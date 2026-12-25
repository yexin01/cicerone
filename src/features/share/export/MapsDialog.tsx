/** One Google Maps route per day, in the order of the plan. */

import { Copy } from 'lucide-react';
import { useMemo } from 'react';
import { Button, buttonClass, cn, Dialog, ExternalLink, toast } from '../../../components/ui/index.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { GOOGLE_MAPS_MOBILE_MAX_WAYPOINTS, googleMapsDayRouteUrl } from '../../../../shared/links.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sanitizeForSharing } from '../../../../shared/storage.ts';
import { copyText } from '../model/clipboard.ts';

const waypoints = (url: string) => new URL(url).searchParams.get('waypoints')?.split('|').length ?? 0;

async function copy(url: string) {
  if (await copyText(url)) toast.success('Link copied', { id: 'link-copied' });
  else toast.error('This browser did not allow copying. Open the route instead.');
}

export function MapsDialog({ trip, onClose }: { trip: Itinerary; onClose: () => void }) {
  // Without Google's coordinates: a link gets passed on like any file.
  const days = useMemo(
    () => sanitizeForSharing(trip).days.map((day) => ({ day, route: googleMapsDayRouteUrl(day) })),
    [trip],
  );
  const manyStops = days.some(
    ({ route }) => route && waypoints(route.url) > GOOGLE_MAPS_MOBILE_MAX_WAYPOINTS,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Google Maps day by day"
      description="Each link opens one day as a route, in the order of your plan."
    >
      <ul className="flex flex-col divide-y divide-border text-sm">
        {days.map(({ day, route }) => (
          <li key={day.dayNumber} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
            <div>
              <h3 className="text-subheading">
                Day {day.dayNumber} · {formatDate(day.date)}
              </h3>
              {day.title ? <p className="text-muted-foreground">{day.title}</p> : null}
            </div>
            {route ? (
              <>
                <div className="flex flex-wrap gap-2">
                  <ExternalLink
                    href={route.url}
                    showHost={false}
                    className={cn(
                      buttonClass({ variant: 'outline', size: 'sm' }),
                      'touch-target no-underline',
                    )}
                  >
                    Open in Google Maps<span className="sr-only">, day {day.dayNumber}</span>
                  </ExternalLink>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="touch-target"
                    leadingIcon={<Copy aria-hidden="true" className="size-4" />}
                    onClick={() => void copy(route.url)}
                  >
                    Copy link<span className="sr-only">, day {day.dayNumber}</span>
                  </Button>
                </div>
                {route.omittedWaypoints > 0 ? (
                  <p className="text-caption font-medium text-warning">
                    Google Maps takes only so many stops in one route:{' '}
                    {countLabel(route.omittedWaypoints, 'stop')} of this day{' '}
                    {route.omittedWaypoints === 1 ? 'is' : 'are'} not on it.
                  </p>
                ) : null}
                {route.skippedStops > 0 ? (
                  <p className="text-caption text-muted-foreground">
                    {countLabel(route.skippedStops, 'stop')} without a location{' '}
                    {route.skippedStops === 1 ? 'is' : 'are'} not on the route.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground">
                {day.activities.length > 0
                  ? 'No stop of this day has a location yet.'
                  : 'Nothing planned yet.'}
              </p>
            )}
          </li>
        ))}
      </ul>
      {manyStops ? (
        <p className="mt-4 text-caption text-muted-foreground">
          On a phone without the Google Maps app, only the first few stops of a route may show.
        </p>
      ) : null}
    </Dialog>
  );
}
