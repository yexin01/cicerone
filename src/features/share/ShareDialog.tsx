// Walking-skeleton version: the sharing workstream (U7a) replaces this file and keeps the props.
import { Copy } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Button, Callout, Dialog, Field, Input, Switch, toast } from '../../components/ui/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import type { ShareOptions } from '../../../shared/share.ts';
import { shareLink } from './files.ts';

/** Longer links are cut off by some chat and mail apps. */
const LONG_LINK = 8000;

const CHOICES: Array<[keyof ShareOptions, string, string]> = [
  ['includeLogistics', 'Include bookings and where you stay', 'Flight numbers, references and addresses'],
  ['includeNotes', 'Include your notes', 'Your own notes on stops'],
  ['includeCosts', 'Include what you paid', 'Estimates are always included'],
];

export function ShareDialog({
  tripId,
  open,
  onOpenChange,
}: {
  tripId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Share this trip"
      description="Anyone with the link can read the plan. The trip travels inside the link; nothing is uploaded."
    >
      <ShareLink tripId={tripId} />
    </Dialog>
  );
}

function ShareLink({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const [options, setOptions] = useState<ShareOptions>({});
  const field = useRef<HTMLInputElement>(null);
  const link = useMemo(
    () => (trip ? shareLink(trip, options, window.location.origin) : null),
    [trip, options],
  );
  if (!trip) return null;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied');
    } catch {
      field.current?.select();
      toast.info('Copy the selected link yourself', { description: 'This browser did not allow copying.' });
    }
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-3">
        {CHOICES.map(([key, label, description]) => (
          <Switch
            key={key}
            label={label}
            description={description}
            checked={options[key] === true}
            onCheckedChange={(on) => setOptions((current) => ({ ...current, [key]: on }))}
          />
        ))}
      </div>
      {link ? (
        <>
          <Field label="Share link">
            <Input ref={field} readOnly value={link} onFocus={(event) => event.target.select()} />
          </Field>
          {link.length > LONG_LINK ? (
            <p className="text-caption text-muted-foreground">
              This is a long link, and some apps cut long links short. If it does not open for the other
              person, send them the trip file from Export instead.
            </p>
          ) : null}
          <Button
            className="self-start"
            leadingIcon={<Copy aria-hidden="true" className="size-4" />}
            onClick={() => void copy()}
          >
            Copy link
          </Button>
        </>
      ) : (
        <Callout tone="warning">
          This trip is too large to fit in a link. Send the trip file from Export instead.
        </Callout>
      )}
    </div>
  );
}
