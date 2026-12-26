/** Adding a suggested or saved place to a day. */

import { useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { addToDay } from '../places/index.ts';
import { keptTitle, stopFromPin, type PreviewPin, type SavedPin } from './mapModel.ts';

export function AddToPlanDialog({
  tripId,
  trip,
  pin,
  initialDay,
  onClose,
}: {
  tripId: string;
  trip: Itinerary;
  pin: PreviewPin | SavedPin;
  initialDay: number;
  onClose: () => void;
}) {
  const kept = keptTitle(pin, useCapabilities().placeDetailsUi === 'google_ui_kit');
  const borrowed = kept === undefined;
  const [day, setDay] = useState(String(initialDay));
  const [name, setName] = useState('');
  const title = (kept ?? name).trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title) return;
    if (addToDay(trip, tripId, Number(day), stopFromPin(pin, title))) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      title={borrowed ? 'Add to your plan' : `Add ${pin.title}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="map-add-to-day" aria-disabled={!title}>
            Add to plan
          </Button>
        </>
      }
    >
      <form id="map-add-to-day" onSubmit={submit} className="flex flex-col gap-4">
        {borrowed ? (
          <Field label="Name for this stop" hint="Your own words, for example “Lunch near the river”.">
            <Input value={name} onChange={(event) => setName(event.target.value)} required autoFocus />
          </Field>
        ) : null}
        <Field label="Day">
          <Select
            value={day}
            onValueChange={setDay}
            options={trip.days.map((d) => ({
              value: String(d.dayNumber),
              label: `Day ${d.dayNumber} · ${formatDate(d.date)}`,
            }))}
          />
        </Field>
      </form>
    </Dialog>
  );
}
