/** Moving a stop without dragging: pick the day and what it comes after. */

import { useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Select } from '../../../components/ui/index.ts';
import { useProfileStore } from '../../../lib/stores/profile.ts';
import { useTrip } from '../../../lib/stores/trips.ts';
import { effectivePreferences } from '../../../lib/trip/itinerary.ts';
import { slotOnDay } from '../../../../shared/engine/schedule.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { locate } from '../model/drag.ts';

export interface MoveStopDialogProps {
  tripId: string;
  activityId: string;
  onMove: (toDayNumber: number, toIndex: number) => void;
  onClose: () => void;
}

export default function MoveStopDialog({ tripId, activityId, onMove, onClose }: MoveStopDialogProps) {
  const trip = useTrip(tripId);
  const found = trip ? locate(trip, activityId) : null;
  const [day, setDay] = useState(found?.day.dayNumber ?? 1);
  const [position, setPosition] = useState<string | null>(null);
  const profile = useProfileStore((s) => s.profile.preferences);
  if (!trip || !found) return null;

  const target = trip.days.find((d) => d.dayNumber === day);
  const others = target?.activities.filter((a) => a.id !== activityId) ?? [];
  const sameDay = day === found.day.dayNumber;
  // Positions count the other stops; by default the stop stays where it is, or goes where it fits best.
  const suggested =
    sameDay || !target
      ? found.index
      : slotOnDay(target, found.activity, effectivePreferences(trip, profile).dayEnd);
  const index = Math.min(Number(position ?? suggested), others.length);
  const unchanged = sameDay && index === found.index;
  const blocked = found.activity.type === 'blocked';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (unchanged) onClose();
    else onMove(day, index);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Move ${found.activity.title}`}
      description={
        blocked ? 'It keeps its time. Change that with Edit.' : 'Times after it are worked out again.'
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="move-stop">
            Move
          </Button>
        </>
      }
    >
      <form id="move-stop" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Day">
          <Select
            value={String(day)}
            data-autofocus=""
            onValueChange={(value) => {
              setDay(Number(value));
              setPosition(null);
            }}
            options={trip.days.map((d) => ({
              value: String(d.dayNumber),
              label: `Day ${d.dayNumber}, ${formatDate(d.date)}${d.dayNumber === found.day.dayNumber ? ' (now)' : ''}`,
            }))}
          />
        </Field>
        {blocked ? null : (
          <Field label="Position">
            <Select
              value={String(index)}
              onValueChange={setPosition}
              options={[
                { value: '0', label: 'First' },
                ...others.map((a, i) => ({ value: String(i + 1), label: `After ${a.title}` })),
              ]}
            />
          </Field>
        )}
      </form>
    </Dialog>
  );
}
