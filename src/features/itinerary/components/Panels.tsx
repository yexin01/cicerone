/** The one dialog that can be open over the timeline. */

import { toastWithUndo } from '../../../components/trip/undo.ts';
import { DialogUnavailable, onDemand } from '../../../components/ui/index.ts';
import { AlternativesDialog, RefineDialog } from '../../trip-tools/index.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ActionHost, ItineraryActions } from '../actions.ts';
import type { Panel } from '../context.ts';
import { locate } from '../model/drag.ts';
import { dialogChunks } from './dialogChunks.ts';

const views = { Unavailable: DialogUnavailable };
const AddStopDialog = onDemand(() => dialogChunks.add().then((m) => m.default), views);
const MoveStopDialog = onDemand(() => dialogChunks.move().then((m) => m.default), views);
const FindPlaceDialog = onDemand(() => dialogChunks.match().then((m) => m.default), views);

export interface PanelsProps extends ActionHost {
  tripId: string;
  trip: Itinerary;
  panel: Panel;
  actions: ItineraryActions;
  onClose: () => void;
}

export function Panels({ tripId, trip, panel, actions, announce, focus, onClose }: PanelsProps) {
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
    case 'match':
      return (
        <FindPlaceDialog
          tripId={tripId}
          activityId={panel.activityId}
          onChoose={(patch) => {
            const title = locate(trip, panel.activityId)?.activity.title ?? 'the stop';
            onClose();
            const done = actions.apply(
              [{ op: 'update_activity', activityId: panel.activityId, patch }],
              `Set the place for ${title}`,
            );
            if (!done) return;
            announce(`${title} is matched to a place.`);
            focus([`title:${panel.activityId}`]);
            if (done === 'changed') toastWithUndo(tripId, `Set the place for ${title}`);
          }}
          onClose={onClose}
        />
      );
    case 'alternatives':
      return (
        <AlternativesDialog tripId={tripId} activityId={panel.activityId} open onOpenChange={onOpenChange} />
      );
    case 'refine':
      return (
        <RefineDialog
          tripId={tripId}
          {...(panel.dayNumber === undefined ? {} : { dayNumber: panel.dayNumber })}
          open
          onOpenChange={onOpenChange}
        />
      );
  }
}
