import { Ticket } from 'lucide-react';
import { Button, Callout } from '../../../components/ui/index.ts';
import type { FormApi } from './formApi.ts';
import { TransferFields } from './TransferFields.tsx';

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
      <TransferFields
        legend="Getting there"
        noun="Arrival"
        value={draft.arrival}
        onChange={(arrival) => change({ arrival })}
      />
      <TransferFields
        legend="Going home"
        noun="Departure"
        value={draft.departure}
        timeError={errors.departure}
        onChange={(departure) => change({ departure })}
      />
    </div>
  );
}
