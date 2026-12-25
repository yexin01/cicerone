import { AccountMenu } from '../features/auth/index.ts';
import { ModeBadge } from './shell/ModeBadge.tsx';
import { OfflineBanner } from './shell/OfflineBanner.tsx';
import { StorageNotice } from './shell/StorageNotice.tsx';

/*
 * The places where features plug into the app shell. Replace the insides and keep the names.
 */

/** Header: the mode badge, e.g. "Demo mode". */
export function StatusSlot() {
  return <ModeBadge />;
}

/** Header: sign in / account menu. */
export function AccountSlot() {
  return <AccountMenu />;
}

/** Under the header, full width. */
export function BannerSlot() {
  return (
    <>
      <OfflineBanner />
      <StorageNotice />
    </>
  );
}
