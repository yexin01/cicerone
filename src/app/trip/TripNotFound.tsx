import { MapPinOff } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { LoadingBlock } from '../../components/ui/LoadingBlock.tsx';
import { useDocumentTitle } from '../../components/ui/hooks/useDocumentTitle.ts';
import { AuthDialog, syncNow, useSession, useSyncStatus } from '../../features/auth/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { Page, PageHeader } from '../layout/Page.tsx';

/** The trip is not in this browser. It may still be in the account, which takes a moment to answer. */
export function TripNotFound() {
  const { cloud } = useCapabilities();
  const { status } = useSession();
  const { state, error } = useSyncStatus();
  const [signingIn, setSigningIn] = useState(false);
  // one answer is enough: the checks that follow in the background would only make this flicker
  const [answered, setAnswered] = useState(false);
  if (!answered && state === 'synced') setAnswered(true);
  const signedIn = status === 'signed-in';
  const failed = signedIn && !answered && (state === 'error' || state === 'offline');
  const looking = status === 'loading' || (signedIn && !answered && !failed);
  useDocumentTitle(looking ? 'Trip' : 'Trip not found');

  if (looking) {
    return (
      <Page width="narrow">
        <PageHeader title="Looking for that trip" />
        <LoadingBlock label={signedIn ? 'Getting the trips in your account' : 'Loading'} />
      </Page>
    );
  }
  const elsewhere = (
    <>
      <LinkButton to="/trips" variant={cloud && !signedIn ? 'outline' : 'primary'}>
        My trips
      </LinkButton>
      <LinkButton to="/plan" variant="outline">
        Plan a new trip
      </LinkButton>
    </>
  );
  return (
    <Page width="narrow">
      <PageHeader title="We could not find that trip" />
      {failed ? (
        <ErrorState
          title="The trips in your account could not be loaded"
          message={error ?? 'You are offline. The trip opens here once you are connected.'}
          onRetry={() => void syncNow()}
          action={elsewhere}
        />
      ) : (
        <EmptyState
          icon={<MapPinOff />}
          title={signedIn ? 'It is not in your account either' : 'It is not saved in this browser'}
          description={
            signedIn
              ? 'It may have been deleted. For a trip of someone else, ask them for a share link.'
              : cloud
                ? 'It may have been deleted. If you planned it signed in, sign in to open it here.'
                : 'It may have been deleted, or it was planned on another device. A share link opens it here.'
          }
          action={
            <>
              {cloud && !signedIn ? <Button onClick={() => setSigningIn(true)}>Sign in</Button> : null}
              {elsewhere}
            </>
          }
        />
      )}
      <AuthDialog open={signingIn} onOpenChange={setSigningIn} />
    </Page>
  );
}
