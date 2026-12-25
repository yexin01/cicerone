import { TriangleAlert } from 'lucide-react';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';

/** Says so when the browser cannot keep what the traveler is doing. */
export function StorageNotice() {
  const trips = useTripsStore((s) => s.persistError);
  const profile = useProfileStore((s) => s.persistError);
  const skipped = useTripsStore((s) => s.skippedEntries);
  const message =
    trips?.message ??
    profile?.message ??
    (skipped > 0
      ? 'Some saved trips could not be read. They are kept as they are and have not been changed.'
      : null);
  return (
    // the live region stays mounted so that a new problem is announced
    <div role="status" data-print="hide">
      {message ? (
        <p className="flex items-center justify-center gap-2 border-b border-warning/35 bg-warning-subtle px-4 py-2 text-center text-caption font-semibold">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
          {message}
        </p>
      ) : null}
    </div>
  );
}
