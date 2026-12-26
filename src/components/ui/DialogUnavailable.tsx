import { useEffect, useEffectEvent } from 'react';
import { toast } from './toast.ts';

/** Stands in for a dialog that could not be downloaded: says so and closes it. */
export function DialogUnavailable({ onClose }: { onClose: () => void }) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    toast.error('That could not be opened', {
      id: 'dialog-unavailable',
      description: 'Check your connection. If a new version of Cicerone is out, reloading helps.',
      action: { label: 'Reload', onClick: () => window.location.reload() },
    });
    close();
  }, []);
  return null;
}
