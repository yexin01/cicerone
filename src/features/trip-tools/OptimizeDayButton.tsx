/** Offers a shorter order for one day, or says why there is none to offer. */

import { Route } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Button, Dialog, Popover } from '../../components/ui/index.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { canReorder } from './optimize/evaluate.ts';
import { Unavailable } from './shared/Unavailable.tsx';

function NotLoaded({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onOpenChange={onClose} title="Optimize" size="sm">
      <Unavailable />
    </Dialog>
  );
}

const OptimizeDialog = lazy(() =>
  import('./optimize/OptimizeDialog.tsx').catch(() => ({ default: NotLoaded })),
);

const icon = <Route aria-hidden="true" className="size-4" />;

export function OptimizeDayButton({ tripId, dayNumber }: { tripId: string; dayNumber: number }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const [open, setOpen] = useState(false);
  const day = trip?.days.find((d) => d.dayNumber === dayNumber);
  if (!trip || !day || readOnly) return null;
  const label = `Optimize day ${dayNumber}`;

  if (!canReorder(day)) {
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
        bookings, travel and stops without a place keep their position.
      </Popover>
    );
  }
  return (
    <>
      <Button size="sm" variant="ghost" leadingIcon={icon} aria-label={label} onClick={() => setOpen(true)}>
        Optimize
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <OptimizeDialog tripId={tripId} trip={trip} day={day} onClose={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
}
