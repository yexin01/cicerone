import { SharedTripPage } from '../../features/share/index.ts';

/** A trip carried entirely in the URL hash: nothing is sent to a server. */
export function LinkSharePage() {
  return <SharedTripPage />;
}
