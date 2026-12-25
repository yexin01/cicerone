// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import { Route } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, toast } from '../../components/ui/index.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { optimizeDayOrder } from '../../../shared/engine/optimize.ts';
import { formatDuration } from '../../../shared/format.ts';
import type { DayPlan } from '../../../shared/schemas.ts';

export function OptimizeDayButton({ tripId, dayNumber }: { tripId: string; dayNumber: number }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const [open, setOpen] = useState(false);
  const day = trip?.days.find((d) => d.dayNumber === dayNumber);
  if (!day || readOnly) return null;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        leadingIcon={<Route aria-hidden="true" className="size-4" />}
        aria-label={`Optimise day ${dayNumber}`}
        onClick={() => setOpen(true)}
      >
        Optimise
      </Button>
      {open ? <Proposal tripId={tripId} day={day} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Proposal({ tripId, day, onClose }: { tripId: string; day: DayPlan; onClose: () => void }) {
  const result = optimizeDayOrder(day);
  const saved = Math.round(result.beforeMinutes - result.afterMinutes);
  const titles = new Map(day.activities.map((a) => [a.id, a.title]));

  const apply = () => {
    editTrip(tripId, [{ op: 'reorder_day', dayNumber: day.dayNumber, activityIds: result.activityIds }], {
      label: `Optimise day ${day.dayNumber}`,
    });
    onClose();
    toast.success(`Day ${day.dayNumber} reordered`);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Optimise day ${day.dayNumber}`}
      size="sm"
      footer={
        result.changed ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Keep my order
            </Button>
            <Button onClick={apply}>Apply new order</Button>
          </>
        ) : (
          <Button onClick={onClose}>Done</Button>
        )
      }
    >
      {result.changed ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            This order saves about {formatDuration(saved)} of travel. Times are estimated from straight-line
            distances.
          </p>
          <ol className="flex list-decimal flex-col gap-1 pl-5">
            {result.activityIds.map((id) => (
              <li key={id}>{titles.get(id)}</li>
            ))}
          </ol>
        </div>
      ) : (
        <p className="text-sm">This day is already in a good order, or too few of its stops can be moved.</p>
      )}
    </Dialog>
  );
}
