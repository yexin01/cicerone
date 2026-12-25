/**
 * Reads a pasted confirmation into the form. Before a trip exists there is nothing to apply a
 * booking to, so this fills the draft; on a trip, `BookingImportDialog` does that job. Render it
 * outside the planner's own form.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Button, Callout, Dialog, Field, Textarea, toast } from '../../../components/ui/index.ts';
import { useImportBooking } from '../../../lib/api/queries.ts';
import { bookingFill } from './booking.ts';
import type { FormApi } from './formApi.ts';

export function BookingPasteDialog({
  open,
  onOpenChange,
  form,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: FormApi;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Import a booking"
      description="Paste a flight, train or hotel confirmation. It is sent to the planning service to be read, and is not stored."
    >
      <Booking form={form} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function Booking({ form, onDone }: { form: FormApi; onDone: () => void }) {
  const [text, setText] = useState('');
  const booking = useImportBooking({ handlesErrors: true });
  const { cancel } = booking;
  // Closing the dialog abandons what was still being read.
  useEffect(() => cancel, [cancel]);

  const read = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) booking.mutate({ text: text.trim() });
  };
  const fill = booking.data ? bookingFill(form.draft, booking.data) : null;

  const use = () => {
    if (!fill) return;
    form.change(fill.patch);
    toast.success('Added to your trip details');
    onDone();
  };

  return (
    <div className="flex flex-col gap-3 text-sm">
      <form onSubmit={read} className="flex flex-col gap-2">
        <Field label="Confirmation text">
          <Textarea
            rows={6}
            maxLength={30000}
            data-autofocus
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
      {booking.data && fill ? (
        fill.filled.length === 0 ? (
          <Callout tone="info" live>
            No new flight, train or stay details were found in that text. You can type them into the form.
          </Callout>
        ) : (
          <section aria-label="Found in the booking" className="flex flex-col gap-2">
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {booking.data.found.map((line, i) => (
                <li key={i} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">Fills in: {fill.filled.join(', ')}.</p>
            {fill.keptDates ? <p className="text-muted-foreground">{fill.keptDates}</p> : null}
            <Button className="self-start" onClick={use}>
              Use these details
            </Button>
          </section>
        )
      ) : null}
    </div>
  );
}
