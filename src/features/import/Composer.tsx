/** The box everything starts from: paste, type, or pick files. Says what will be read before it is. */

import { ImagePlus, Sparkles, Ticket } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, type Ref } from 'react';
import { Button, Callout, Field, Textarea } from '../../components/ui/index.ts';
import { describeDetected, detect, MAX_TEXT } from './detect.ts';
import { platformNote } from './platforms.ts';

export interface ComposerProps {
  value: string;
  onValueChange: (value: string) => void;
  textRef: Ref<HTMLTextAreaElement>;
  onRead: () => void;
  onFiles: (files: File[]) => void;
  onAddFiles: () => void;
  onBooking?: () => void;
  onPasteText: () => void;
  online: boolean;
}

export function Composer({
  value,
  onValueChange,
  textRef,
  onRead,
  onFiles,
  onAddFiles,
  onBooking,
  onPasteText,
  online,
}: ComposerProps) {
  const tooLong = value.length > MAX_TEXT;
  const detected = tooLong ? null : detect(value);
  const only = detected?.inputs.length === 1 ? detected.inputs[0] : undefined;
  const site = only?.kind === 'link' ? platformNote(only.url) : null;
  const ready = online && !tooLong && value.trim() !== '';

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (ready) onRead();
  };
  const shortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Field
        label="Paste a link or some notes"
        hint={
          (detected && describeDetected(detected)) ?? 'A blog, a video, a list from a friend, your own notes.'
        }
        error={
          tooLong
            ? `This is longer than can be read at once (${MAX_TEXT.toLocaleString()} characters). Paste a shorter part.`
            : undefined
        }
      >
        <Textarea
          ref={textRef}
          rows={3}
          autoGrow
          maxRows={10}
          value={value}
          placeholder="https://… or “Dinner at Da Enzo, sunset from the Orange Garden”"
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={shortcut}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            // a copied picture: there is no text to insert, so read the picture
            if (files.length === 0 || event.clipboardData.getData('text/plain')) return;
            event.preventDefault();
            onFiles(files);
          }}
        />
      </Field>
      {site ? (
        <Callout
          tone={site.kind === 'partial' ? 'info' : 'warning'}
          action={
            site.kind === 'partial' ? undefined : (
              <>
                <Button size="sm" variant="outline" onClick={onPasteText}>
                  {site.kind === 'maps_export' ? 'Paste the names' : 'Paste the caption'}
                </Button>
                <Button size="sm" variant="outline" onClick={onAddFiles}>
                  {site.kind === 'maps_export' ? 'Add the export' : 'Add a screenshot'}
                </Button>
              </>
            )
          }
        >
          {site.message}
        </Callout>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={!ready}
          leadingIcon={<Sparkles aria-hidden="true" className="size-4" />}
        >
          Read it
        </Button>
        <Button
          variant="outline"
          onClick={onAddFiles}
          disabled={!online}
          leadingIcon={<ImagePlus aria-hidden="true" className="size-4" />}
        >
          Add files
        </Button>
        {onBooking ? (
          <Button
            variant="outline"
            onClick={onBooking}
            leadingIcon={<Ticket aria-hidden="true" className="size-4" />}
          >
            Add a booking
          </Button>
        ) : null}
      </div>
      <p className="text-caption text-muted-foreground">
        Screenshots and map files can also be dropped here. You check everything before it is saved.
      </p>
    </form>
  );
}
