import { Field, Input, Select, TimeInput } from '../../../components/ui/index.ts';
import type { TransferType } from '../../../../shared/schemas.ts';
import type { DraftTransfer } from '../model.ts';
import { TRANSFER_OPTIONS } from '../options.ts';

/** How, when and where a trip begins or ends. */
export function TransferFields({
  legend,
  noun,
  value,
  timeError,
  onChange,
}: {
  legend: string;
  /** "Arrival" or "Departure", to name each field on its own. */
  noun: string;
  value: DraftTransfer;
  timeError?: string | undefined;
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
        <Field label={`${noun} time`} optional error={timeError} className="w-40">
          <TimeInput value={value.time} onValueChange={(time) => set({ time })} />
        </Field>
        <Field label={`${noun} airport or station`} optional className="min-w-[min(12rem,100%)] flex-1">
          <Input
            maxLength={200}
            value={value.location}
            onChange={(e) => set({ location: e.target.value, coordinates: undefined, address: undefined })}
          />
        </Field>
        {value.reference !== undefined ? (
          <Field label={`${noun} flight, train or booking number`} className="min-w-[min(12rem,100%)] flex-1">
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
