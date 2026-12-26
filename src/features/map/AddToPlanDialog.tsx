/** Adding a suggested or saved place to a day. */

import { useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input, Select } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { guessStopType } from '../../lib/trip/stopType.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { addToDay } from '../places/index.ts';
import type { PreviewPin, SavedPin } from './mapModel.ts';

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
  const { placeDetailsUi } = useCapabilities();
  const place = pin.kind === 'preview' ? pin.place : pin.saved.place;
  // A Google name is never written into a trip. A saved place is named by what the traveler pasted,
  // and in strict mode a suggestion's name is already our own.
  const borrowed =
    pin.kind === 'preview' && place?.provider === 'google' && placeDetailsUi !== 'google_ui_kit';
  const [day, setDay] = useState(String(initialDay));
  const [name, setName] = useState('');
  const title = (borrowed ? name : pin.title).trim().slice(0, 200);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title) return;
    const saved = pin.kind === 'saved' ? pin.saved : undefined;
    const activity: NewActivity = {
      title,
      type:
        saved?.category ??
        guessStopType(place?.primaryTypeLabel, place?.primaryType, ...(place?.types ?? []), title) ??
        'custom',
      durationMinutes: 60,
      coordinates: pin.at,
      ...(place ? { place: { provider: place.provider, id: place.id } } : {}),
      ...(place?.address && place.provider !== 'google' ? { location: place.address.slice(0, 300) } : {}),
    };
    if (addToDay(trip, tripId, Number(day), activity)) onClose();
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
