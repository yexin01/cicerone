import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';

export function OfflineBanner() {
  const online = useOnlineStatus();
  return (
    // the live region stays mounted so that going offline is announced
    <div role="status" data-print="hide">
      {online ? null : (
        <p className="flex items-center justify-center gap-2 border-b border-warning/35 bg-warning-subtle px-4 py-2 text-center text-caption font-semibold">
          <WifiOff aria-hidden="true" className="size-4 shrink-0 text-warning" />
          You are offline. Planning, search and live information need a connection.
        </p>
      )}
    </div>
  );
}
