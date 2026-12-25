/** Swap suggestions for one stop. */

import { lazy, Suspense } from 'react';
import { Dialog, LoadingBlock, Sheet, useIsMobile } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { findStop } from '../../lib/trip/selectors.ts';
import { Unavailable } from './shared/Unavailable.tsx';

const Alternatives = lazy(() =>
  import('./alternatives/Alternatives.tsx').catch(() => ({ default: Unavailable })),
);

export interface AlternativesDialogProps {
  tripId: string;
  activityId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A steer to start with, e.g. "indoors". */
  initialHint?: string | undefined;
}

export function AlternativesDialog({
  tripId,
  activityId,
  open,
  onOpenChange,
  initialHint,
}: AlternativesDialogProps) {
  const trip = useTrip(tripId);
  const phone = useIsMobile();
  const demo = useCapabilities().mode === 'demo';
  const title = trip ? findStop(trip, activityId)?.activity.title : undefined;
  if (!open || title === undefined) return null;

  const body = (
    <Suspense fallback={<LoadingBlock label="Opening suggestions" />}>
      <Alternatives
        tripId={tripId}
        activityId={activityId}
        initialHint={initialHint}
        onDone={() => onOpenChange(false)}
      />
    </Suspense>
  );
  const shared = {
    open: true,
    onOpenChange,
    title: `Alternatives for ${title}`,
    description: `${demo ? 'Sample places from the demo data' : 'Real places nearby'}. Swapping is one step you can undo.`,
    children: body,
  };
  // On large screens a side sheet leaves the map, and the pins of the suggestions, in view.
  return phone ? <Dialog {...shared} /> : <Sheet side="left" {...shared} />;
}
