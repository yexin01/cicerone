/** Warnings about the trip as a whole: shown once, here, not on every stop. */

import { TriangleAlert, Info } from 'lucide-react';
import { useState } from 'react';
import { Collapsible } from '../../../components/ui/index.ts';
import { useTripWarnings } from '../../../lib/stores/trips.ts';

export function TripNotices({ tripId }: { tripId: string }) {
  const notices = useTripWarnings(tripId).trip;
  const [open, setOpen] = useState(false);
  if (notices.length === 0) return null;
  const serious = notices.some((n) => n.severity !== 'info');
  const Icon = serious ? TriangleAlert : Info;
  return (
    <div
      className={
        serious
          ? 'rounded-lg border border-warning/35 bg-warning-subtle px-3'
          : 'rounded-lg border border-border bg-muted/60 px-3'
      }
    >
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        triggerClassName="text-sm"
        title={
          <span className="flex items-center gap-2">
            <Icon aria-hidden="true" className={serious ? 'size-4 text-warning' : 'size-4'} />
            {notices.length === 1 ? '1 note about this trip' : `${notices.length} notes about this trip`}
          </span>
        }
      >
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {notices.map((notice) => (
            <li key={`${notice.code}:${notice.message}`} className="break-words">
              {notice.message}
            </li>
          ))}
        </ul>
      </Collapsible>
    </div>
  );
}
