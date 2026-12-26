/** Adding a stop: search for a real place, or type anything (a nap, a call, a friend's address). */

import { useRef, useState, type FormEvent } from 'react';
import { Button, Callout, Dialog, Field, Input, Select, Spinner } from '../../../components/ui/index.ts';
import { usePlaceDetails } from '../../../lib/api/queries.ts';
import { useOnlineStatus } from '../../../lib/hooks/useOnlineStatus.ts';
import { useTrip } from '../../../lib/stores/trips.ts';
import { searchCentre } from '../../../lib/trip/selectors.ts';
import { kindOfPlace, kindOfWords, visitOf } from '../../../../shared/engine/placeKind.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { formatDuration } from '../../../../shared/format.ts';
import type { NewActivity } from '../../../../shared/ops.ts';
import {
  ActivityTypeSchema,
  type ActivityType,
  type LatLng,
  type PlaceRef,
} from '../../../../shared/schemas.ts';
import { PlaceAutocomplete, type PlaceSelection } from '../../places/index.ts';
import type { Placement } from '../model/edits.ts';
import { durationChoices } from '../model/input.ts';
import { typeOptions } from './typeInfo.ts';

export interface AddStopDialogProps {
  tripId: string;
  dayNumber: number;
  /** Set when added from between two cards. */
  afterId?: string | undefined;
  onAdd: (draft: NewActivity, placement: Placement) => boolean;
  onClose: () => void;
}

interface Picked {
  ref: PlaceRef;
  label: string;
  location?: LatLng | undefined;
}

const capitalise = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

export default function AddStopDialog({ tripId, dayNumber, afterId, onAdd, onClose }: AddStopDialogProps) {
  const trip = useTrip(tripId);
  const online = useOnlineStatus();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [type, setType] = useState<ActivityType | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [time, setTime] = useState('');
  const [day, setDay] = useState(dayNumber);
  const [submitted, setSubmitted] = useState(false);
  /** The last two values of the box: a chosen suggestion overwrites what was typed. */
  const typed = useRef({ last: '', before: '' });
  const details = usePlaceDetails(picked?.ref, { name: picked?.label ?? '' });

  if (!trip) return null;
  const plan = trip.days.find((d) => d.dayNumber === day);
  const after = day === dayNumber ? plan?.activities.find((a) => a.id === afterId) : undefined;
  const found = picked ? details.data : undefined;
  const guessed = picked ? (kindOfPlace(found ?? {}, name) ?? 'culture') : (kindOfWords(name) ?? 'custom');
  const shownType = type ?? guessed;
  const usual = visitOf(shownType, found, name);
  const length = duration ?? usual.durationMinutes;

  const choose = (selection: PlaceSelection) => {
    if (!selection.ref) {
      typed.current = { last: selection.name, before: typed.current.last };
      setName(selection.name);
      setPicked(null);
      return;
    }
    const words = selection.name === typed.current.last ? typed.current.before : typed.current.last;
    // A Google name may not be stored in the trip, so the traveler's own words stay as the title.
    setName(selection.ref.provider === 'google' ? capitalise(words.trim()) || 'Saved place' : selection.name);
    setPicked({ ref: selection.ref, label: selection.name, location: selection.location });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    const title = name.trim().slice(0, 200);
    if (!title) return;
    const coordinates = picked?.location ?? found?.location;
    const address = found && picked?.ref.provider !== 'google' ? found.address : undefined;
    const draft: NewActivity = {
      title,
      type: shownType,
      durationMinutes: length,
      // "dinner" says when, unless the "+" after another stop was pressed for it
      ...(time ? { time, timeChosen: true } : usual.time && !after ? { time: usual.time } : {}),
      ...(picked ? { place: picked.ref } : {}),
      ...(picked && coordinates ? { coordinates } : {}),
      ...(address ? { location: address.slice(0, 300) } : {}),
    };
    if (onAdd(draft, { dayNumber: day, ...(after ? { afterId: after.id } : {}) })) onClose();
  };

  const near = searchCentre(trip, plan?.dayNumber);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Add a stop"
      description={
        after && !time
          ? `Right after ${after.title} on day ${day}.`
          : `Day ${day}${plan ? `, ${formatDate(plan.date)}` : ''}. ${time ? 'It goes where its time belongs.' : 'It goes where it fits best unless you set a time.'}`
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="add-stop">
            Add stop
          </Button>
        </>
      }
    >
      <form id="add-stop" noValidate onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <PlaceAutocomplete
            kind="place"
            label="Place or activity"
            placeholder="Search, or type anything"
            value={name}
            onSelect={choose}
            {...(near ? { near } : {})}
            autoFocus
          />
          <p role="status" className="mt-1.5 text-caption text-muted-foreground empty:hidden">
            {picked ? (
              <>
                Matched to {picked.label}.{picked.ref.provider === 'google' ? ' Source: Google Maps.' : ''}
                {details.isFetching ? <Spinner size="sm" className="ml-2 inline-block align-middle" /> : null}
              </>
            ) : null}
          </p>
          {submitted && !name.trim() ? (
            <p role="alert" className="mt-1.5 text-caption font-medium text-danger">
              Say what you want to add.
            </p>
          ) : null}
          {/* said up front; once they type, the search box says it itself */}
          {online || name ? null : (
            <Callout tone="warning" className="mt-2">
              You are offline. Add it as typed; you can match it to a place later.
            </Callout>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Type">
            <Select
              value={shownType}
              onValueChange={(value) => setType(ActivityTypeSchema.parse(value))}
              options={typeOptions()}
            />
          </Field>
          <Field label="Length">
            <Select
              value={String(length)}
              onValueChange={(value) => setDuration(Number(value))}
              options={durationChoices(length).map((minutes) => ({
                value: String(minutes),
                label: formatDuration(minutes),
              }))}
            />
          </Field>
          <Field label="Starts" optional hint="Leave empty to fit it in">
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
          {trip.days.length > 1 ? (
            <Field label="Day">
              <Select
                value={String(day)}
                onValueChange={(value) => setDay(Number(value))}
                options={trip.days.map((d) => ({
                  value: String(d.dayNumber),
                  label: `Day ${d.dayNumber}, ${formatDate(d.date)}`,
                }))}
              />
            </Field>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
