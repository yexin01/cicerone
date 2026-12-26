import { Ticket } from 'lucide-react';
import { Button, Callout, Field, Input, Select, TimeInput } from '../../../components/ui/index.ts';
import type { TransferType } from '../../../../shared/schemas.ts';
import type { DraftTransfer } from '../model.ts';
import { TRANSFER_OPTIONS } from '../options.ts';
import type { FormApi } from './formApi.ts';

function Transfer({
  legend,
  noun,
  value,
  error,
  onChange,
}: {
  legend: string;
  /** "Arrival" or "Departure", to name each field on its own. */
  noun: string;
  value: DraftTransfer;
  /** What is wrong with the time. */
  error?: string | undefined;
  onChange: (value: DraftTransfer) => void;
}) {
  // A new time or station is not the booked one any more, so its pinned position goes.
  const set = (patch: Partial<DraftTransfer>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-3">
        <Field label={`${noun} by`} className="w-28">
          <Select
            value={value.type}
            onValueChange={(type) => set({ type: type as TransferType })}
            options={TRANSFER_OPTIONS}
          />
        </Field>
        <Field label={`${noun} time`} optional error={error} className="w-40">
          <TimeInput value={value.time} onValueChange={(time) => set({ time })} />
        </Field>
        <Field label={`${noun} airport or station`} optional className="min-w-48 flex-1">
          <Input
            maxLength={200}
            value={value.location}
            onChange={(e) => set({ location: e.target.value, coordinates: undefined, address: undefined })}
          />
        </Field>
        {value.reference !== undefined ? (
          <Field label={`${noun} flight, train or booking number`} className="min-w-48 flex-1">
            <Input
              maxLength={100}
              value={value.reference}
              onChange={(e) => set({ reference: e.target.value })}
            />
          </Field>
        ) : null}
      </div>
    </fieldset>
  );
}

export function Travel({
  form,
  onImport,
  note,
}: {
  form: FormApi;
  onImport: () => void;
  /** Something about an imported booking that the form could not take over. */
  note?: string | undefined;
}) {
  const { draft, errors, change } = form;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            variant="outline"
            leadingIcon={<Ticket aria-hidden="true" className="size-4" />}
            onClick={onImport}
          >
            Import a booking
          </Button>
          <p className="text-caption text-muted-foreground">
            The first and last day are planned around these times.
          </p>
        </div>
        <div role="status">
          {note ? (
            <Callout tone="warning" className="mt-2">
              {note}
            </Callout>
          ) : null}
        </div>
      </div>
      <Transfer
        legend="Getting there"
        noun="Arrival"
        value={draft.arrival}
        onChange={(arrival) => change({ arrival })}
      />
      <Transfer
        legend="Going home"
        noun="Departure"
        value={draft.departure}
        error={errors.departure}
        onChange={(departure) => change({ departure })}
      />
    </div>
  );
}
