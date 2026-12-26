/** The link that needs no account: the trip travels inside it. */

import { Copy, Download, Share2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, Callout, ExternalLink, Field, Input, toast } from '../../../components/ui/index.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { tripName } from '../../../lib/trip/labels.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ShareOptions } from '../../../../shared/share.ts';
import { canShareNatively, copyText, shareNatively } from '../model/clipboard.ts';
import { downloadFile } from '../model/download.ts';
import { shareableFile } from '../model/exportFiles.ts';
import { LONG_LINK_LENGTH, type ShareLink } from '../model/shareLink.ts';

function DownloadCopy({ trip, options }: { trip: Itinerary; options: ShareOptions }) {
  return (
    <Button
      variant="outline"
      size="sm"
      leadingIcon={<Download aria-hidden="true" className="size-4" />}
      onClick={() => {
        const file = shareableFile(trip, options);
        downloadFile(file);
        toast.success('File downloaded', {
          description: 'They can open it from My trips with “Restore from a file”.',
        });
      }}
    >
      Download a copy to send
    </Button>
  );
}

export function LinkSection({
  trip,
  options,
  link,
}: {
  trip: Itinerary;
  options: ShareOptions;
  /** `null` while it is being made. */
  link: ShareLink | null;
}) {
  const field = useRef<HTMLInputElement>(null);
  const { cloud } = useCapabilities();
  const [copied, setCopied] = useState<string | null>(null);

  if (link?.status === 'too_large') {
    return (
      <Callout
        tone="warning"
        title="This trip does not fit in a link"
        action={<DownloadCopy trip={trip} options={options} />}
        live
      >
        Send it as a file instead, with the same choices as above.
        {cloud && link.fits ? ' A short link, below, can hold it too.' : ''}
      </Callout>
    );
  }

  const url = link?.url ?? '';
  const copy = async () => {
    if (!link) return;
    if (await copyText(url)) {
      setCopied(url);
      toast.success('Link copied', { id: 'link-copied' });
      return;
    }
    field.current?.focus();
    field.current?.select();
    toast.info('Copy the selected link yourself', { description: 'This browser did not allow copying.' });
  };
  const share = async () => {
    if (link && !(await shareNatively({ title: tripName(link.shared), url }))) {
      toast.error('This device could not open its share menu. Copy the link instead.');
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Field
        label="Share link"
        hint="The plan is inside the link itself: nothing is uploaded, and changes you make later are not in it."
      >
        <Input ref={field} readOnly value={url} onFocus={(event) => event.target.select()} />
      </Field>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-wrap gap-2">
          <Button
            leadingIcon={<Copy aria-hidden="true" className="size-4" />}
            aria-disabled={!link || undefined}
            onClick={() => void copy()}
          >
            Copy link
          </Button>
          {canShareNatively() ? (
            <Button
              variant="outline"
              leadingIcon={<Share2 aria-hidden="true" className="size-4" />}
              aria-disabled={!link || undefined}
              onClick={() => void share()}
            >
              Share…
            </Button>
          ) : null}
        </div>
        {link ? (
          <ExternalLink href={url} showHost={false} className="touch-target inline-flex items-center">
            Open it as they will
          </ExternalLink>
        ) : null}
      </div>
      {/* Stays mounted, so that the change is announced. */}
      <p role="status" className="text-caption font-medium text-warning empty:hidden">
        {link && copied !== null && copied !== url
          ? 'The link has changed since you copied it. Copy it again.'
          : ''}
      </p>
      {url.length > LONG_LINK_LENGTH ? (
        <div className="flex flex-col items-start gap-1.5 text-caption text-muted-foreground">
          <p>This is a long link, and some chat apps cut long links. If that happens, send a file instead.</p>
          <DownloadCopy trip={trip} options={options} />
        </div>
      ) : null}
    </div>
  );
}
