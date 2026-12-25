import { WifiOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

export function OfflineBanner() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine);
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
