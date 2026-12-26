import { MapPinned } from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  EmptyState,
  ErrorState,
  LinkButton,
  LoadingBlock,
  Spinner,
} from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { AuthDialog, syncNow, useSession, useSyncStatus } from '../auth/index.ts';

/** There is no trip in this browser, which says little until the account has answered. */
export function NoTrips({ onRestore }: { onRestore: () => void }) {
  const { cloud } = useCapabilities();
  const { status } = useSession();
  const { state, error, lastSyncedAt } = useSyncStatus();
  const [signingIn, setSigningIn] = useState(false);
  const waiting = status === 'signed-in' && lastSyncedAt === null;
  const canSignIn = cloud && status === 'signed-out';

  if (status === 'loading') return <LoadingBlock />;
  if (waiting && (state === 'error' || state === 'offline')) {
    return (
      <ErrorState
        title="The trips in your account could not be loaded"
        message={error ?? 'You are offline. They appear here once you are connected.'}
        onRetry={() => void syncNow()}
        action={<LinkButton to="/plan">Plan a trip</LinkButton>}
      />
    );
  }

  const text = waiting
    ? { title: 'Getting the trips in your account', description: 'New trips are kept here too.' }
    : {
        title: 'No trips yet',
        description: `Plan your first trip and it will be kept here. ${
          canSignIn
            ? 'Signed in before? Your trips are in your account.'
            : 'Coming from another device? Restore a backup.'
        }`,
      };
  return (
    <>
      <EmptyState
        icon={waiting ? <Spinner /> : <MapPinned />}
        {...text}
        action={
          <>
            <LinkButton to="/plan">Plan a trip</LinkButton>
            {canSignIn ? (
              <Button variant="outline" onClick={() => setSigningIn(true)}>
                Sign in
              </Button>
            ) : null}
            <Button variant="outline" onClick={onRestore}>
              Restore a backup
            </Button>
          </>
        }
      />
      <AuthDialog open={signingIn} onOpenChange={setSigningIn} />
    </>
  );
}
