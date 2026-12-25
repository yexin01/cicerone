/** Removing everything from the account. Typed confirmation, since it cannot be undone. */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Callout, Dialog, Field, Input, toast } from '../../components/ui/index.ts';
import { deleteCloudData } from './account.ts';

const WORD = 'delete';

export function DeleteCloudDataDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // Mounted only while open, so that it opens empty every time.
  return open ? <Content onOpenChange={onOpenChange} /> : null;
}

function Content({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmed = typed.trim().toLowerCase() === WORD;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCloudData();
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : 'That did not work.');
      return;
    }
    onOpenChange(false);
    toast.success('Cloud data deleted', {
      id: 'account',
      description: 'You are signed out. Your trips are still in this browser.',
    });
  };

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="Delete cloud data?"
      size="sm"
      dismissable={!busy}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="delete-cloud-data"
            variant="danger"
            loading={busy}
            disabled={!confirmed}
          >
            Delete cloud data
          </Button>
        </>
      }
    >
      <form
        id="delete-cloud-data"
        className="flex flex-col gap-4"
        onSubmit={(e) => void submit(e)}
        noValidate
      >
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          <li>Every trip and your travel profile are removed from your account, for good.</li>
          <li>Short share links stop working.</li>
          <li>The trips in this browser stay, and you are signed out everywhere.</li>
          <li>Your sign-in itself is not deleted; ask whoever runs this server for that.</li>
        </ul>
        <Field label={`Type “${WORD}” to confirm`}>
          <Input
            data-autofocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </Field>
        {error ? (
          <Callout tone="danger" live>
            Deleting did not finish. {error} You are still signed in, so you can try again.
          </Callout>
        ) : null}
      </form>
    </Dialog>
  );
}
