/**
 * A confirmation email or ticket becomes arrival, departure, stay and, when the document says when,
 * blocks in the plan. Everything read is shown for correction first; nothing is applied unasked.
 */

import { Paperclip, X } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import {
  Button,
  Callout,
  Dialog,
  Field,
  IconButton,
  LinkButton,
  Select,
  Spinner,
  Textarea,
  toast,
} from '../../components/ui/index.ts';
import { useImportBooking } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useGeneration } from '../../lib/stores/generation.ts';
import { useTripList, useTripMeta } from '../../lib/stores/trips.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { undoOfLastChange } from '../../lib/trip/undo.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import type { ImportBookingResponse } from '../../../shared/api.ts';
import { attachmentKind, AttachmentError, prepareImage, preparePdf } from './attachments.ts';
import {
  blocksFor,
  bookingOps,
  draftFrom,
  hasAnything,
  reviewedResponse,
  type BookingDraft,
} from './bookingDraft.ts';
import { leaveForSetup } from './handoff.ts';
import { BookingReview } from './BookingReview.tsx';
import { describeProblem } from './problems.ts';

const MAX_TEXT = 30_000;

export interface BookingImportDialogProps {
  tripId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * For trip setup, where there is no trip to write to yet: receives the reviewed values, with
   * everything the document did not state left out.
   */
  onResult?: (booking: ImportBookingResponse) => void;
}

export function BookingImportDialog({ open, ...props }: BookingImportDialogProps) {
  // mounted only while open, so a reopened dialog starts clean and a closed one stops reading
  return open ? <BookingFlow {...props} /> : null;
}

function BookingFlow({ tripId, onOpenChange, onResult }: Omit<BookingImportDialogProps, 'open'>) {
  const trips = useTripList();
  const [picked, setPicked] = useState('');
  // trip setup (`onResult`) is about a new trip: never write into one that happens to exist
  const own = onResult ? undefined : picked || (trips.length === 1 ? trips[0]?.id : undefined);
  const target = tripId ?? own;
  const trip = useTrip(target);
  const readOnly = useTripMeta(target)?.ephemeral === true;
  const online = useOnlineStatus();
  const { status, canPlan } = useCapabilities();
  const booking = useImportBooking({ handlesErrors: true });
  const planState = useGeneration()?.status;
  const planUnfinished = planState === 'running' || planState === 'failed';
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [read, setRead] = useState<{ response: ImportBookingResponse; draft: BookingDraft } | null>(null);
  const [nothing, setNothing] = useState(false);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  /** Counts up whenever a reading is abandoned, so a late preparation is not sent. */
  const attempt = useRef(0);
  const { cancel } = booking;
  useEffect(
    () => () => {
      attempt.current += 1;
      cancel();
    },
    [cancel],
  );

  const tooLong = text.length > MAX_TEXT;
  const unavailable = status === 'ready' && !canPlan;
  const busy = preparing || booking.isPending;
  const ready = online && !unavailable && !tooLong && (text.trim() !== '' || file !== null);
  const error = booking.error;

  const attach = (chosen: File | undefined) => {
    if (!chosen) return;
    const kind = attachmentKind(chosen);
    if (kind !== 'image' && kind !== 'pdf') {
      setFileProblem(`${chosen.name}: attach a picture or a PDF of the confirmation, or paste its text.`);
      return;
    }
    setFileProblem(null);
    setNothing(false);
    setFile(chosen);
  };

  const pasted = (event: ClipboardEvent) => {
    const [first] = event.clipboardData.files;
    if (!first || event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    attach(first);
  };

  const send = async () => {
    if (!ready || busy) return;
    const mine = ++attempt.current;
    setFileProblem(null);
    setNothing(false);
    booking.reset();
    let attachment: { imageBase64: string; mimeType: string } | undefined;
    if (file) {
      setPreparing(true);
      try {
        attachment = attachmentKind(file) === 'pdf' ? await preparePdf(file) : await prepareImage(file);
      } catch (failure) {
        if (mine === attempt.current) {
          setFileProblem(
            failure instanceof AttachmentError ? failure.message : 'That file could not be read.',
          );
        }
        return;
      } finally {
        setPreparing(false);
      }
    }
    if (mine !== attempt.current) return;
    booking.mutate(
      {
        text: text.trim(),
        ...(attachment ? { imageBase64: attachment.imageBase64, mimeType: attachment.mimeType } : {}),
      },
      {
        onSuccess: (response) => {
          const draft = draftFrom(response);
          if (hasAnything(draft)) {
            setTicked({});
            setRead({ response, draft });
          } else setNothing(true);
        },
      },
    );
  };

  const stop = () => {
    attempt.current += 1;
    setPreparing(false);
    cancel();
    booking.reset();
  };

  const blocks = read && trip ? blocksFor(trip, read.draft, read.response.bookingReference) : [];
  const chosen = blocks.filter((block) => block.activity && (ticked[block.key] ?? block.on));
  const ops = read && trip && !readOnly ? bookingOps(trip, read.draft, read.response, chosen) : [];

  const apply = () => {
    if (!read) return;
    if (target && trip && !readOnly && ops.length > 0) {
      const label = 'Add booking details';
      const result = editTrip(target, ops, { label });
      if (!result?.applied) {
        toast.error('The booking could not be added', {
          description: result?.errors[0]?.message ?? 'The trip was not found.',
        });
        return;
      }
      const failed = result.errors.length;
      const undo = undoOfLastChange(target);
      toast.success('Booking details added', {
        ...(failed > 0 ? { description: result.errors[0]?.message ?? '' } : {}),
        action: {
          label: 'Undo',
          onClick: () => {
            if (!undo()) toast.info('The plan has changed since. Use Undo in the trip.');
          },
        },
      });
    }
    onResult?.(reviewedResponse(read.draft, read.response));
    onOpenChange(false);
  };

  const applyLabel = onResult && !target ? 'Use these details' : 'Apply to trip';
  const canApply = onResult ? true : ops.length > 0;

  const footer = read ? (
    <>
      <Button variant="ghost" onClick={() => setRead(null)}>
        Back
      </Button>
      <Button onClick={apply} disabled={!canApply}>
        {applyLabel}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={() => (busy ? stop() : onOpenChange(false))}>
        {busy ? 'Stop reading' : 'Cancel'}
      </Button>
      <Button onClick={() => void send()} disabled={!ready} loading={busy}>
        Read booking
      </Button>
    </>
  );

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      title={read ? 'Check what was found' : 'Add a booking'}
      description={
        read
          ? 'Correct anything that is off. Empty fields change nothing.'
          : 'Flights, trains, stays and tickets. The confirmation is sent to an AI model to be read; only what you apply is kept.'
      }
      footer={footer}
    >
      {read ? (
        <div className="flex flex-col gap-5 text-sm">
          {!tripId && !onResult ? (
            trips.length > 0 ? (
              <Field label="Add to trip">
                <Select
                  value={target ?? ''}
                  onValueChange={setPicked}
                  placeholder="Choose a trip"
                  options={trips.map((entry) => ({ value: entry.id, label: tripName(entry.trip) }))}
                />
              </Field>
            ) : planUnfinished ? (
              // the planner shows that plan instead of its form
              <Callout tone="info" title="There is no trip to add this to yet">
                Your plan is not finished. Add this booking once the trip is there.
              </Callout>
            ) : (
              <Callout
                tone="info"
                title="There is no trip to add this to yet"
                action={
                  <LinkButton
                    size="sm"
                    to="/plan"
                    onClick={() => leaveForSetup(reviewedResponse(read.draft, read.response))}
                  >
                    Plan a trip with this
                  </LinkButton>
                }
              >
                Arrival, departure, your stay, dates, destination and travelers are filled into the new trip.
                Tickets and other bookings are not: add those once the trip is there.
              </Callout>
            )
          ) : null}
          {readOnly ? (
            <Callout tone="info">This trip is read-only, so nothing can be added to it.</Callout>
          ) : null}
          <BookingReview
            draft={read.draft}
            onChange={(draft) => setRead({ ...read, draft })}
            trip={trip}
            blocks={blocks}
            ticked={ticked}
            onTick={(key, on) => setTicked((before) => ({ ...before, [key]: on }))}
          />
          {target && trip && !readOnly && ops.length === 0 && !onResult ? (
            <p className="text-muted-foreground">The trip already has all of this.</p>
          ) : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          {!online ? (
            <Callout tone="warning">You are offline. Reading a booking needs a connection.</Callout>
          ) : unavailable ? (
            <Callout tone="info">
              Reading bookings needs the AI model, which is not set up here. You can type your arrival and
              hotel into the trip details instead.
            </Callout>
          ) : null}
          <Field
            label="Confirmation text"
            hint="Paste the whole email: times, numbers and addresses."
            error={
              tooLong
                ? `Only ${MAX_TEXT.toLocaleString()} characters can be read at once. Paste the part with the times and addresses.`
                : undefined
            }
          >
            <Textarea
              rows={6}
              value={text}
              data-autofocus=""
              onChange={(event) => {
                setText(event.target.value);
                setNothing(false);
              }}
              onPaste={pasted}
            />
          </Field>
          <input
            ref={fileRef}
            type="file"
            hidden
            data-testid="booking-file"
            accept="image/*,application/pdf,.pdf,.heic,.heif"
            onChange={(event) => {
              attach(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          {file ? (
            <p className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted px-3 py-1.5">
              <Paperclip aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <IconButton label={`Remove ${file.name}`} size="sm" onClick={() => setFile(null)}>
                <X aria-hidden="true" />
              </IconButton>
            </p>
          ) : (
            <Button
              variant="outline"
              className="self-start"
              leadingIcon={<Paperclip aria-hidden="true" className="size-4" />}
              onClick={() => fileRef.current?.click()}
            >
              Attach a screenshot or PDF
            </Button>
          )}
          {busy ? (
            <p role="status" className="flex items-center gap-2">
              <Spinner size="sm" />
              {preparing ? 'Preparing your file' : 'Reading the booking'}
            </p>
          ) : null}
          {fileProblem ? (
            <Callout tone="danger" live>
              {fileProblem}
            </Callout>
          ) : null}
          {error ? <Failure error={error} online={online} /> : null}
          {nothing ? (
            <Callout tone="info" live title="No travel details found">
              No flight, train, stay or ticket could be read from that. Check that the whole confirmation is
              there.
            </Callout>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}

function Failure({ error, online }: { error: unknown; online: boolean }) {
  const problem = describeProblem(error, { kind: 'text', online });
  return (
    <Callout tone="danger" live title={problem.title}>
      {problem.message}
    </Callout>
  );
}
