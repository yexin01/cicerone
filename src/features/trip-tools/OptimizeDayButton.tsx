/** Offers a shorter order for one day, or says why there is none to offer. */

import { Route } from 'lucide-react';
import { useState } from 'react';
import { Button, DialogUnavailable, onDemand, Popover } from '../../components/ui/index.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { destinationNow } from '../../lib/trip/selectors.ts';
import { canReorder, holdStarted } from './optimize/evaluate.ts';

const OptimizeDialog = onDemand(() => import('./optimize/OptimizeDialog.tsx').then((m) => m.default), {
  Unavailable: DialogUnavailable,
});

const icon = <Route aria-hidden="true" className="size-4" />;

export function OptimizeDayButton({ tripId, dayNumber }: { tripId: string; dayNumber: number }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const [open, setOpen] = useState(false);
  const day = trip?.days.find((d) => d.dayNumber === dayNumber);
  if (!trip || !day || readOnly) return null;
  const label = `Optimize day ${dayNumber}`;

  if (!canReorder(holdStarted(day, destinationNow(trip)))) {
    return (
      <Popover
        label={`Why day ${dayNumber} cannot be optimized`}
        trigger={
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={icon}
            aria-label={label}
            aria-disabled="true"
            className="text-muted-foreground opacity-70"
          >
            Optimize
          </Button>
        }
      >
        Nothing to reorder: it takes two stops next to each other that are free to move. Locked stops, meals,
        bookings, travel, evening plans, stops you gave a time, stops without a place and what has already
        begun keep their position.
      </Popover>
    );
  }
  return (
    <>
      <Button size="sm" variant="ghost" leadingIcon={icon} aria-label={label} onClick={() => setOpen(true)}>
        Optimize
      </Button>
      {open ? <OptimizeDialog tripId={tripId} trip={trip} day={day} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
