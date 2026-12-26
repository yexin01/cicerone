/** Dates, party, travel and stay of a trip that is planned already. Loaded when first opened. */

import { useId, useState, type FormEvent } from 'react';
import { editWithUndo } from '../../components/trip/undo.ts';
import { Button, Callout, DateInput, Dialog, Field, Stepper, confirm } from '../../components/ui/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { MAX_TRIP_DAYS } from '../../../shared/schemas.ts';
import { formatStay } from './dates.ts';
import { StayFields } from './form/StayFields.tsx';
import { TransferFields } from './form/TransferFields.tsx';
import { stopAtUnfinished } from './form/unfinished.ts';
import { changesTo, consequences, datesProblem, detailsOf, type TripDetails } from './tripDetails.ts';

export interface TripDetailsDialogProps {
  tripId: string;
  onClose: () => void;
}

export function TripDetailsDialog({ tripId, onClose }: TripDetailsDialogProps) {
  const trip = useTrip(tripId);
  return trip ? <DetailsForm tripId={tripId} trip={trip} onClose={onClose} /> : null;
}

function DetailsForm({ tripId, trip, onClose }: TripDetailsDialogProps & { trip: Itinerary }) {
  const formId = useId();
  const [before] = useState(() => detailsOf(trip));
  const [details, setDetails] = useState(before);
  const [locating, setLocating] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const change = (patch: Partial<TripDetails>) => setDetails((now) => ({ ...now, ...patch }));

  const patch = changesTo(trip, before, details);
  const problem = datesProblem(details);
  const notes = consequences(trip, before, details);

  const leave = async () => {
    const dropped =
      !patch ||
      (await confirm({
        title: 'Leave without saving?',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
      }));
    if (dropped) onClose();
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locating || stopAtUnfinished(event.currentTarget)) return;
    if (problem) {
      setAttempted(true);
      return;
    }
    if (patch) {
      editWithUndo(tripId, [{ op: 'update_trip', patch }], {
        label: 'Edit trip details',
        title: 'Trip details saved',
      });
    }
    onClose();
  };

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={() => void leave()}
      title="Trip details"
      description="When you go, who is coming, and how you arrive, leave and stay."
      footer={
        <>
          <Button variant="ghost" onClick={() => void leave()}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={locating}>
            Save details
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={save} noValidate className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-start gap-x-3 gap-y-4">
            <Field
              label="Start date"
              error={attempted ? problem : undefined}
              className="min-w-[min(11rem,100%)] flex-1"
            >
              <DateInput value={details.startDate} onValueChange={(startDate) => change({ startDate })} />
            </Field>
            <Stepper
              label="Days"
              min={1}
              max={MAX_TRIP_DAYS}
              value={details.days}
              onValueChange={(days) => change({ days })}
            />
            <Stepper
              label="Travelers"
              min={1}
              max={50}
              value={details.travelers}
              onValueChange={(travelers) => change({ travelers })}
            />
          </div>
          <p className="text-sm text-muted-foreground">{formatStay(details.startDate, details.days)}</p>
          <div role="status" className="empty:hidden">
            {notes.length > 0 ? (
              <Callout tone="info">
                {notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </Callout>
            ) : null}
          </div>
        </div>
        <TransferFields
          legend="Getting there"
          noun="Arrival"
          value={details.arrival}
          onChange={(arrival) => change({ arrival })}
        />
        <TransferFields
          legend="Going home"
          noun="Departure"
          value={details.departure}
          onChange={(departure) => change({ departure })}
        />
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="mb-2 text-sm font-semibold">Your stay</legend>
          <StayFields
            stay={details.stay}
            near={trip.center}
            onChange={(stay, busy) => {
              change({ stay });
              setLocating(busy);
            }}
          />
        </fieldset>
      </form>
    </Dialog>
  );
}
