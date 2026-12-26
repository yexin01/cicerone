/** The account button in the header: who is signed in, whether trips are synced, and the ways out. */

import { CircleCheck, CircleUserRound, CloudOff, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import {
  Avatar,
  Button,
  IconButton,
  Popover,
  Separator,
  Spinner,
  confirm,
  toast,
} from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { addLocalTrips, signOut, syncNow, unsentChanges } from './account.ts';
import { AuthDialog } from './AuthDialog.tsx';
import { useAuthStore } from './authStore.ts';
import type { AuthUser } from './authStore.ts';
import { DeleteCloudDataDialog } from './DeleteCloudDataDialog.tsx';
import { restart } from './restart.ts';
import { useCloudStore } from './runtime.ts';
import type { CloudStatus } from './sync/status.ts';
import { useSupabaseConfig } from './useSession.ts';

const plural = (count: number, one: string, many: string) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

function ago(iso: string, now: number): string {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (minutes >= 0) return 'just now';
  if (minutes > -60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  return hours > -24 ? relative.format(hours, 'hour') : relative.format(Math.round(hours / 24), 'day');
}

const needsAttention = (cloud: CloudStatus) => cloud.state === 'error' || cloud.rejected > 0;

export function AccountMenu() {
  const [dialog, setDialog] = useState<'sign-in' | 'delete' | null>(null);
  const { cloud } = useCapabilities();
  useSupabaseConfig();
  const user = useAuthStore((s) => s.user);
  const sync = useCloudStore();
  const signedInUser = cloud ? user : null;
  const attention = signedInUser !== null && needsAttention(sync);

  /** Sends what is waiting; says how much is left if anything is. */
  const sendFirst = async (): Promise<string | null> => {
    const saving = sync.pending > 0 ? toast.info('Saving your changes…', { duration: Infinity }) : null;
    const left = await unsentChanges();
    if (saving) toast.dismiss(saving);
    return left > 0 ? `${plural(left, 'change has', 'changes have')} not reached your account yet` : null;
  };

  const leave = async () => {
    const left = await sendFirst();
    if (left) {
      const anyway = await confirm({
        title: 'Sign out with unsent changes?',
        body: `${left}. They stay in this browser and are sent the next time you sign in here.`,
        confirmLabel: 'Sign out',
        cancelLabel: 'Stay signed in',
      });
      if (!anyway) return;
    }
    const failed = await signOut();
    if (failed) toast.error('Could not sign out', { id: 'account', description: failed });
    else toast.success('Signed out', { id: 'account', description: 'Your trips stay in this browser.' });
  };

  const leaveNothing = async (userId: string) => {
    const left = await sendFirst();
    // Fetched when needed: this menu is on every page.
    const clearing = await import('./clearBrowser.ts').catch(() => null);
    if (!clearing) {
      toast.error('Could not clear this browser', {
        id: 'account',
        description: 'Check your connection and try again.',
      });
      return;
    }
    const onlyHere = clearing.tripsOnlyHere(userId);
    const sure = await confirm({
      title: 'Sign out and clear this browser?',
      body: [
        'Your trips, profile, conversations, drafts and places saved for later are removed from this browser. What is in your account stays there.',
        ...(left ? [`${left} and will be lost.`] : []),
        ...(onlyHere > 0
          ? [`${plural(onlyHere, 'trip is', 'trips are')} not in your account and will be gone for good.`]
          : []),
      ].join(' '),
      confirmLabel: 'Sign out and clear',
      danger: true,
    });
    if (!sure) return;
    const failed = await clearing.signOutAndClear(userId);
    if (failed) toast.error('Could not sign out', { id: 'account', description: failed });
    else restart();
  };

  return (
    <>
      <Popover
        label="Account"
        align="end"
        className="w-80"
        trigger={
          <IconButton label={attention ? 'Account (sync needs attention)' : 'Account'} className="relative">
            {signedInUser ? (
              <Avatar
                size="sm"
                name={signedInUser.name ?? signedInUser.email ?? 'You'}
                src={signedInUser.avatarUrl}
              />
            ) : (
              <CircleUserRound aria-hidden="true" />
            )}
            {attention ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-2.5 rounded-full border-2 border-surface bg-warning"
              />
            ) : null}
          </IconButton>
        }
      >
        {(close) => {
          const open = (next: 'sign-in' | 'delete') => {
            close();
            setDialog(next);
          };
          return (
            <div className="flex flex-col gap-3 p-1 text-sm">
              {signedInUser ? (
                <SignedIn
                  user={signedInUser}
                  sync={sync}
                  close={close}
                  onSignOut={() => {
                    close();
                    void leave();
                  }}
                  onSignOutAndClear={() => {
                    close();
                    void leaveNothing(signedInUser.id);
                  }}
                  onDelete={() => open('delete')}
                />
              ) : (
                <SignedOut cloud={cloud} close={close} onSignIn={() => open('sign-in')} />
              )}
            </div>
          );
        }}
      </Popover>
      <AuthDialog open={dialog === 'sign-in'} onOpenChange={(next) => setDialog(next ? 'sign-in' : null)} />
      <DeleteCloudDataDialog
        open={dialog === 'delete'}
        onOpenChange={(next) => setDialog(next ? 'delete' : null)}
      />
    </>
  );
}

function ProfileLink({ close }: { close: () => void }) {
  return (
    <Link
      href="/profile"
      onClick={close}
      className="inline-flex min-h-8 items-center self-start font-medium text-primary underline pointer-coarse:min-h-11"
    >
      Your travel profile
    </Link>
  );
}

function SignedOut({ cloud, close, onSignIn }: { cloud: boolean; close: () => void; onSignIn: () => void }) {
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="font-semibold">Trips are saved in this browser</p>
        <p className="text-muted-foreground">
          {cloud
            ? 'Sign in to keep them safe and have them on your other devices. Your travel profile comes along.'
            : "There is no account and nothing is synced. Clearing the browser's data removes your trips."}
        </p>
      </div>
      {cloud ? (
        <Button fullWidth onClick={onSignIn}>
          Sign in
        </Button>
      ) : null}
      <ProfileLink close={close} />
    </>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <span aria-hidden="true" className="mt-0.5 flex shrink-0 [&_svg]:size-4">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">{children}</div>
    </div>
  );
}

function SyncStatus({ sync }: { sync: CloudStatus }) {
  // Read when the popover opens or the status changes; a live clock is not worth it here.
  const [now] = useState(() => Date.now());
  const synced = sync.lastSyncedAt ? (
    <span className="text-caption text-muted-foreground">
      Last synced {ago(sync.lastSyncedAt, Math.max(now, Date.parse(sync.lastSyncedAt)))}
    </span>
  ) : null;

  let line: ReactNode;
  if (sync.state === 'offline') {
    line = (
      <Line icon={<CloudOff className="text-warning" />}>
        <span className="font-medium">Offline</span>
        <span className="text-muted-foreground">Changes are sent when you reconnect.</span>
        {synced}
      </Line>
    );
  } else if (sync.state === 'error') {
    line = (
      <Line icon={<TriangleAlert className="text-danger" />}>
        <span className="font-medium">Not synced</span>
        <span className="text-muted-foreground">{sync.error}</span>
        {synced}
        <Button size="sm" variant="outline" className="self-start" onClick={() => void syncNow()}>
          Try again
        </Button>
      </Line>
    );
  } else if (sync.state === 'synced') {
    line = (
      <Line icon={<CircleCheck className="text-success" />}>
        <span className="font-medium">
          {sync.pending > 0 ? 'Changes waiting to sync' : 'All changes saved'}
        </span>
        {synced}
      </Line>
    );
  } else {
    line = (
      <Line icon={<Spinner size="sm" />}>
        <span className="font-medium">Syncing…</span>
      </Line>
    );
  }
  return <div role="status">{line}</div>;
}

function SignedIn({
  user,
  sync,
  close,
  onSignOut,
  onSignOutAndClear,
  onDelete,
}: {
  user: AuthUser;
  sync: CloudStatus;
  close: () => void;
  onSignOut: () => void;
  onSignOutAndClear: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-col">
        <p className="truncate font-semibold">{user.name ?? user.email ?? 'Signed in'}</p>
        {user.name && user.email ? (
          <p className="truncate text-caption text-muted-foreground">{user.email}</p>
        ) : null}
      </div>
      <SyncStatus sync={sync} />
      {sync.unreadable > 0 ? (
        <p className="text-caption text-muted-foreground">
          {plural(sync.unreadable, 'item', 'items')} in your account could not be read by this version of the
          app and {sync.unreadable === 1 ? 'was' : 'were'} left untouched.
        </p>
      ) : null}
      {sync.rejected > 0 ? (
        <p className="text-caption text-muted-foreground">
          {sync.refusal === 'space'
            ? `Your account is full. ${plural(sync.rejected, 'trip is', 'trips are')} only in this browser. Delete trips you no longer need to make room.`
            : `${
                sync.refusal === 'size'
                  ? `${plural(sync.rejected, 'trip is', 'trips are')} too large for your account.`
                  : `The server did not accept ${plural(sync.rejected, 'trip', 'trips')}.`
              } ${sync.rejected === 1 ? 'It stays' : 'They stay'} in this browser.`}
        </p>
      ) : null}
      {sync.localOnly > 0 || sync.profileLocal ? (
        <div className="flex flex-col items-start gap-1.5 rounded-md bg-muted p-2.5">
          <p className="text-caption">
            {sync.localOnly === 0
              ? 'Your travel profile is'
              : sync.profileLocal
                ? `Your travel profile and ${plural(sync.localOnly, 'trip', 'trips')} are`
                : plural(sync.localOnly, 'trip is', 'trips are')}{' '}
            only in this browser, not in your account.
          </p>
          <Button size="sm" variant="outline" onClick={() => void addLocalTrips()}>
            Add to my account
          </Button>
        </div>
      ) : null}
      <ProfileLink close={close} />
      <Separator />
      <div className="flex flex-col items-stretch gap-1">
        <Button variant="ghost" size="sm" className="justify-start" onClick={() => void syncNow()}>
          Sync now
        </Button>
        <Button variant="ghost" size="sm" className="justify-start" onClick={onSignOut}>
          Sign out
        </Button>
        <Button variant="ghost" size="sm" className="justify-start" onClick={onSignOutAndClear}>
          Sign out and clear this browser…
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="justify-start text-danger hover:text-danger"
          onClick={onDelete}
        >
          Delete cloud data…
        </Button>
      </div>
    </>
  );
}
