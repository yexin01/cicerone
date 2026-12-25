import { useState, type FormEvent } from 'react';
import { Button, Dialog, Field, Input } from '../../components/ui/index.ts';

/** Mounted while a trip is being renamed, so the box starts from its current name. */
export function RenameDialog({
  name,
  onClose,
  onRename,
}: {
  name: string;
  onClose: () => void;
  onRename: (name: string) => void;
}) {
  const [value, setValue] = useState(name);
  const [empty, setEmpty] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = value.trim();
    if (!next) {
      setEmpty(true);
      return;
    }
    if (next !== name) onRename(next);
    onClose();
  };

  return (
    <Dialog
      open
      size="sm"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Rename trip"
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field label="Trip name" error={empty ? 'Give the trip a name.' : undefined}>
          <Input
            data-autofocus=""
            maxLength={120}
            value={value}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              setEmpty(false);
              setValue(event.target.value);
            }}
          />
        </Field>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Save name</Button>
        </div>
      </form>
    </Dialog>
  );
}
