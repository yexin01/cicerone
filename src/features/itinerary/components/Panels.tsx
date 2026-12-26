/** The one dialog that can be open over the timeline. */

import { useState } from 'react';
import { toastWithUndo } from '../../../components/trip/undo.ts';
import { DialogUnavailable, onDemand } from '../../../components/ui/index.ts';
import { findStop } from '../../../lib/trip/selectors.ts';
import { FindPlaceDialog } from '../../places/index.ts';
import { AlternativesDialog, RefineDialog } from '../../trip-tools/index.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ActionHost, ItineraryActions } from '../actions.ts';
import type { Panel } from '../context.ts';
import { locate } from '../model/drag.ts';
import { dialogChunks } from './dialogChunks.ts';

const views = { Unavailable: DialogUnavailable };
const AddStopDialog = onDemand(() => dialogChunks.add().then((m) => m.default), views);
const MoveStopDialog = onDemand(() => dialogChunks.move().then((m) => m.default), views);

export interface PanelsProps extends ActionHost {
  tripId: string;
  trip: Itinerary;
  panel: Panel;
  actions: ItineraryActions;
  onClose: () => void;
}

export function Panels({ tripId, trip, panel, actions, focus, onClose }: PanelsProps) {
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  switch (panel.kind) {
    case 'add':
      return (
        <AddStopDialog
          tripId={tripId}
          dayNumber={panel.dayNumber}
          afterId={panel.afterId}
          onAdd={(draft, placement) => actions.add(draft, placement) !== null}
          onClose={onClose}
        />
      );
    case 'move':
      return (
        <MoveStopDialog
          tripId={tripId}
          activityId={panel.activityId}
          onMove={(day, index) => {
            const title = locate(trip, panel.activityId)?.activity.title;
            onClose();
            if (actions.moveTo(panel.activityId, day, index)) toastWithUndo(tripId, `Moved ${title}`);
          }}
          onClose={onClose}
        />
      );
    case 'match': {
      const stop = findStop(trip, panel.activityId);
      return stop ? (
        <FindPlaceDialog
          tripId={tripId}
          trip={trip}
          stop={stop}
          // a stop that is matched no longer has the button this was opened with
          onFound={() => focus([`title:${panel.activityId}`])}
          onClose={onClose}
        />
      ) : null;
    }
    case 'alternatives':
      return (
        <AlternativesDialog
          tripId={tripId}
          activityId={panel.activityId}
          initialHint={panel.hint}
          open
          onOpenChange={onOpenChange}
        />
      );
    case 'refine':
      return <RefinePanel tripId={tripId} dayNumber={panel.dayNumber} focus={focus} onClose={onClose} />;
  }
}

function RefinePanel({
  tripId,
  dayNumber,
  focus,
  onClose,
}: Pick<PanelsProps, 'tripId' | 'focus' | 'onClose'> & { dayNumber: number | undefined }) {
  // Read before the dialog takes the focus, as the dialog itself does to hand it back.
  const [opener] = useState(() => document.activeElement);
  return (
    <RefineDialog
      tripId={tripId}
      {...(dayNumber === undefined ? {} : { dayNumber })}
      open
      onOpenChange={(open) => {
        if (open) return;
        onClose();
        // An empty day that has been planned no longer has the button this was opened with.
        if (dayNumber !== undefined && !opener?.isConnected) focus([`plan:${dayNumber}`, `day:${dayNumber}`]);
      }}
    />
  );
}
