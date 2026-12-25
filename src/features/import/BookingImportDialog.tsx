// Walking-skeleton version: the import workstream (U5b) replaces this file and keeps the props.
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Callout, Dialog, Field, Textarea, toast } from '../../components/ui/index.ts';
import { useImportBooking } from '../../lib/api/queries.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import type { ImportBookingResponse } from '../../../shared/api.ts';
import type { TripLogistics } from '../../../shared/schemas.ts';

export interface BookingImportDialogProps {
  tripId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BookingImportDialog({ tripId, open, onOpenChange }: BookingImportDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add a booking"
      description="Paste a confirmation. It is sent to the planning service to be read, and is not stored."
    >
      <Booking tripId={tripId} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

/** The document did not state a field when it is empty: keep what the trip already has. */
function filled<T extends object>(values: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(values ?? {}).filter(([, value]) => value !== undefined && value !== ''),
  ) as Partial<T>;
}

function merge(current: TripLogistics, found: ImportBookingResponse['logistics']): TripLogistics {
  return {
    arrival: { ...current.arrival, ...filled(found.arrival) },
    departure: { ...current.departure, ...filled(found.departure) },
    accommodation: { ...current.accommodation, ...filled(found.accommodation) },
  };
}

function Booking({ tripId, onDone }: { tripId: string | undefined; onDone: () => void }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const [text, setText] = useState('');
  const booking = useImportBooking({ handlesErrors: true });
  const { cancel } = booking;
  useEffect(() => cancel, [cancel]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) booking.mutate({ text: text.trim() });
  };

  const apply = () => {
    if (!tripId || !trip || !booking.data) return;
    const result = editTrip(
      tripId,
      [{ op: 'update_trip', patch: { logistics: merge(trip.logistics, booking.data.logistics) } }],
      { label: 'Add booking details' },
    );
    if (result?.applied) toast.success('Booking details added');
    onDone();
  };

  const found = booking.data?.found ?? [];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <form onSubmit={submit} className="flex flex-col gap-2">
        <Field label="Confirmation text">
          <Textarea
            rows={5}
            maxLength={30000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <Button type="submit" className="self-start" loading={booking.isPending} disabled={!text.trim()}>
          Read booking
        </Button>
      </form>
      {booking.error ? (
        <Callout tone="danger" live title="Could not read that">
          {booking.error.message}
        </Callout>
      ) : null}
      {booking.data ? (
        found.length === 0 ? (
          <Callout tone="info" live>
            No flight, train or stay details were found in that text.
          </Callout>
        ) : (
          <section aria-label="Found in the booking" className="flex flex-col gap-2">
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {found.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {trip && !readOnly ? (
              <Button className="self-start" onClick={apply}>
                Apply to trip
              </Button>
            ) : null}
          </section>
        )
      ) : null}
    </div>
  );
}
