/** Short links the owner can switch off again. Only where the server has accounts. */

import { Copy, Link as LinkIcon, RefreshCw, Share2 } from 'lucide-react';
import { useId, useState } from 'react';
import {
  Button,
  Callout,
  confirm,
  Field,
  Input,
  LoadingBlock,
  Separator,
  toast,
} from '../../../components/ui/index.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { useTripMeta } from '../../../lib/stores/trips.ts';
import { tripName } from '../../../lib/trip/labels.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ShareOptions } from '../../../../shared/share.ts';
import { AuthDialog, useSession } from '../../auth/index.ts';
import { canShareNatively, copyText, shareNatively } from '../model/clipboard.ts';
import { forgetLink, recallLink, rememberLink, sameChoices } from '../model/madeLinks.ts';
import { shareableTrip } from '../model/shareable.ts';
import { useShareBackend, type ShareBackend } from '../shareBackend.ts';

interface Props {
  tripId: string;
  trip: Itinerary;
  options: ShareOptions;
}

const reason = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Check your connection and try again.';

export function CloudSection(props: Props) {
  const { cloud } = useCapabilities();
  const heading = useId();
  if (!cloud) return null;
  return (
    <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-3 lg:col-start-1">
      <Separator />
      <div>
        <h3 id={heading} className="text-subheading">
          Short link
        </h3>
        <p className="text-muted-foreground">
          A short address for a read-only copy, which you can switch off at any time.
        </p>
      </div>
      <Account {...props} />
    </section>
  );
}

function Account(props: Props) {
  const session = useSession();
  const backend = useShareBackend();
  const [signingIn, setSigningIn] = useState(false);

  if (session.status === 'loading') return <LoadingBlock label="Checking your account" />;
  return (
    <>
      {session.status === 'signed-in' && session.user ? (
        backend ? (
          <Links key={session.user.id} {...props} userId={session.user.id} backend={backend} />
        ) : (
          <LoadingBlock label="Connecting to your account" />
        )
      ) : (
        <div className="flex flex-col items-start gap-2">
          <p>Sign in to make one. The link above works without an account.</p>
          <Button variant="outline" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        </div>
      )}
      {/* Outside the branches: signing in must not unmount the dialog that does it. */}
      {signingIn ? <AuthDialog open onOpenChange={setSigningIn} /> : null}
    </>
  );
}

type Task = 'create' | 'update' | 'revoke';

const PROBLEM: Record<Task, string> = {
  create: 'The link was not made',
  update: 'The link still shows the trip as it was',
  revoke: 'The link is still on',
};

function Links({
  tripId,
  trip,
  options,
  userId,
  backend,
}: Props & { userId: string; backend: ShareBackend }) {
  const meta = useTripMeta(tripId);
  const [made, setMade] = useState(() => recallLink(userId, tripId));
  const [busy, setBusy] = useState<Task | null>(null);
  const [failed, setFailed] = useState<{ task: Task; message: string } | null>(null);

  // The trip's own record wins where there is one: the link may have been switched off elsewhere.
  const token = meta?.cloud ? meta.cloud.shareToken : made?.token;
  const url = token
    ? made?.token === token
      ? made.url
      : `${window.location.origin}/shared/${encodeURIComponent(token)}`
    : null;
  const known = made && made.token === token ? made : null;

  const run = async (task: Task, work: () => Promise<void>) => {
    setBusy(task);
    setFailed(null);
    try {
      await work();
    } catch (error) {
      setFailed({ task, message: reason(error) });
    } finally {
      setBusy(null);
    }
  };

  const publish = (task: 'create' | 'update') =>
    run(task, async () => {
      const result = await backend.create(tripId, shareableTrip(trip, options));
      const link = { ...result, options };
      rememberLink(userId, tripId, link);
      setMade(link);
      toast.success(task === 'create' ? 'Short link ready' : 'Short link updated');
    });

  const revoke = async () => {
    const sure = await confirm({
      title: 'Turn off this link?',
      body: 'Nobody will be able to open it again. Copies people already saved stay with them.',
      confirmLabel: 'Turn off link',
      danger: true,
    });
    if (!sure) return;
    await run('revoke', async () => {
      await backend.revoke(tripId);
      forgetLink(userId, tripId);
      setMade(undefined);
      toast.success('Link turned off');
    });
  };

  const copy = async (address: string) => {
    if (await copyText(address)) toast.success('Link copied', { id: 'link-copied' });
    else toast.info('Copy the link yourself', { description: 'This browser did not allow copying.' });
  };

  const share = async (address: string) => {
    // the title goes to another app, so it says no more than the link does
    if (!(await shareNatively({ title: tripName(shareableTrip(trip, {})), url: address }))) {
      toast.error('This device could not open its share menu. Copy the link instead.');
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {url ? (
        <>
          <Field
            label="Short link"
            hint={
              known
                ? sameChoices(known.options, options)
                  ? 'It shows the trip as it was when you made or last updated it.'
                  : 'It was made with other choices. Update it to use the ones above.'
                : 'It shows the trip as it was, and with the choices made, when it was last updated.'
            }
          >
            <Input readOnly value={url} onFocus={(event) => event.target.select()} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              leadingIcon={<Copy aria-hidden="true" className="size-4" />}
              onClick={() => void copy(url)}
            >
              Copy short link
            </Button>
            {canShareNatively() ? (
              <Button
                variant="outline"
                leadingIcon={<Share2 aria-hidden="true" className="size-4" />}
                onClick={() => void share(url)}
              >
                Share short link…
              </Button>
            ) : null}
            <Button
              variant="outline"
              leadingIcon={<RefreshCw aria-hidden="true" className="size-4" />}
              loading={busy === 'update'}
              disabled={busy !== null && busy !== 'update'}
              onClick={() => void publish('update')}
            >
              Update link
            </Button>
            <Button
              variant="ghost"
              className="text-danger"
              loading={busy === 'revoke'}
              disabled={busy !== null && busy !== 'revoke'}
              onClick={() => void revoke()}
            >
              Turn off link
            </Button>
          </div>
        </>
      ) : (
        <Button
          variant="outline"
          className="self-start"
          leadingIcon={<LinkIcon aria-hidden="true" className="size-4" />}
          loading={busy === 'create'}
          onClick={() => void publish('create')}
        >
          Create short link
        </Button>
      )}
      {failed ? (
        <Callout
          tone="danger"
          live
          title={PROBLEM[failed.task]}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void (failed.task === 'revoke' ? revoke() : publish(failed.task))}
            >
              Try again
            </Button>
          }
        >
          {failed.message}
        </Callout>
      ) : null}
    </div>
  );
}
