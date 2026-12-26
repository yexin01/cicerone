/** Editing a stop in place: one form, one undo step, only what changed. */

import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Field, Input, Select, Textarea } from '../../../components/ui/index.ts';
import { isPriceKnown } from '../../../lib/trip/selectors.ts';
import { formatDuration } from '../../../../shared/format.ts';
import type { ActivityPatch } from '../../../../shared/ops.ts';
import { ActivityTypeSchema, type Activity } from '../../../../shared/schemas.ts';
import type { EditField } from '../context.ts';
import { durationChoices, parseAmount } from '../model/input.ts';
import { typeOptions } from './typeInfo.ts';

export interface StopEditorProps {
  activity: Activity;
  currency: string;
  /** The field to put the cursor in. */
  field: EditField;
  /** Time, length and place stay as they are until the traveler unlocks the stop. */
  locked: boolean;
  onSave: (patch: ActivityPatch) => void;
  onCancel: () => void;
}

const amountText = (value: number | undefined) => (value === undefined ? '' : String(value));

export function StopEditor({ activity, currency, field, locked, onSave, onCancel }: StopEditorProps) {
  // As it was when the form opened. Only what the traveler then changes is saved, so that a time
  // moved by something else in the meantime is not quietly put back.
  const [opened] = useState(activity);
  const [title, setTitle] = useState(activity.title);
  const [type, setType] = useState(activity.type);
  const [time, setTime] = useState(activity.time);
  const [duration, setDuration] = useState(String(activity.durationMinutes));
  const [location, setLocation] = useState(activity.location);
  const [estimate, setEstimate] = useState(
    amountText(isPriceKnown(activity) ? activity.estimatedCost : undefined),
  );
  const [actual, setActual] = useState(amountText(activity.actualCost));
  const [notes, setNotes] = useState(activity.userNotes ?? '');
  const [submitted, setSubmitted] = useState(false);

  const cost = parseAmount(estimate);
  const paid = parseAmount(actual);
  const bad = 'Enter a number such as 12 or 12.50.';
  const errors = {
    title: title.trim() === '' ? 'Give the stop a name.' : undefined,
    time: /^\d{2}:\d{2}$/.test(time) ? undefined : 'Enter a start time.',
    estimate: cost === undefined ? bad : undefined,
    actual: paid === undefined ? bad : undefined,
  };
  // Complaints appear on submit, except for amounts: those are wrong as soon as they are typed.
  const shown = {
    title: submitted ? errors.title : undefined,
    time: submitted ? errors.time : undefined,
    estimate: errors.estimate,
    actual: errors.actual,
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) {
      const form = event.currentTarget;
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const patch: ActivityPatch = {};
    const name = title.trim();
    if (name !== opened.title) patch.title = name;
    if (type !== opened.type) patch.type = type;
    if (!locked) {
      if (time !== opened.time) Object.assign(patch, { time, timeChosen: true });
      if (Number(duration) !== opened.durationMinutes) patch.durationMinutes = Number(duration);
      if (location.trim() !== opened.location) patch.location = location.trim();
    }
    if ((cost ?? 0) !== opened.estimatedCost) patch.estimatedCost = cost ?? 0;
    // Typing 0 says that it is free; leaving the field empty says nothing.
    if (cost === 0 && opened.priceDetail?.category !== 'free') {
      patch.priceDetail = { ...opened.priceDetail, category: 'free', amount: 0, perPerson: 0 };
    }
    // An emptied field takes a recorded amount away.
    if (paid !== undefined && paid !== (opened.actualCost ?? null)) patch.actualCost = paid;
    if (notes.trim() !== (opened.userNotes ?? '')) patch.userNotes = notes.trim();
    onSave(patch);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onCancel();
  };

  return (
    <form
      noValidate
      aria-label={`Edit ${activity.title}`}
      onSubmit={submit}
      onKeyDown={onKeyDown}
      className="@container flex flex-col gap-3"
    >
      <Field label="Name" error={shown.title} required>
        <Input
          value={title}
          maxLength={200}
          autoFocus={field === 'title' || (field === 'time' && locked)}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      {locked ? (
        <p className="text-caption text-muted-foreground">
          This stop is locked. Unlock it to change its time, length or place.
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-3 @xs:grid-cols-2">
        <Field label="Starts" error={shown.time}>
          <Input
            type="time"
            value={time}
            disabled={locked}
            autoFocus={field === 'time' && !locked}
            onChange={(e) => setTime(e.target.value)}
          />
        </Field>
        <Field label="Length">
          <Select
            value={duration}
            disabled={locked}
            onValueChange={setDuration}
            options={durationChoices(activity.durationMinutes).map((minutes) => ({
              value: String(minutes),
              label: formatDuration(minutes),
            }))}
          />
        </Field>
        <Field label={`Estimate (${currency})`} hint="For everyone" error={shown.estimate}>
          <Input
            inputMode="decimal"
            value={estimate}
            autoFocus={field === 'cost'}
            onChange={(e) => setEstimate(e.target.value)}
          />
        </Field>
        <Field label={`Paid (${currency})`} hint="Once you know it" error={shown.actual}>
          <Input inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} />
        </Field>
      </div>
      <Field label="Type">
        <Select
          value={type}
          onValueChange={(value) => setType(ActivityTypeSchema.parse(value))}
          options={typeOptions()}
        />
      </Field>
      <Field
        label="Address or meeting point"
        hint={activity.coordinates ? 'Changing this text does not move the pin on the map.' : undefined}
      >
        <Input
          value={location}
          maxLength={300}
          disabled={locked}
          onChange={(e) => setLocation(e.target.value)}
        />
      </Field>
      <Field label="Your notes">
        <Textarea
          value={notes}
          maxLength={2000}
          rows={3}
          autoFocus={field === 'notes'}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
