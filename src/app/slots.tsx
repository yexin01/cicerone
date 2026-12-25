import { OfflineBanner } from './shell/OfflineBanner.tsx';

/*
 * The places where features plug into the app shell. Replace the insides and keep the names.
 */

/** Header: the mode badge, e.g. "Demo mode". */
export function StatusSlot() {
  return null;
}

/** Header: sign in / account menu. */
export function AccountSlot() {
  return null;
}

/** Under the header, full width. */
export function BannerSlot() {
  return <OfflineBanner />;
}
