import { useEffect } from 'react';
import { toast } from '../components/ui/toast.ts';
import { watchForUpdate } from './updates.ts';

/** Makes the app installable and offers a newer build once the browser has downloaded it. */
export function AppUpdates() {
  useEffect(() => {
    // the development server has no worker
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    return watchForUpdate(navigator.serviceWorker, (reload) => {
      toast.info('A new version of Cicerone is ready', {
        id: 'app-update',
        description: 'Your trips stay as they are.',
        action: { label: 'Reload', onClick: reload },
        duration: Infinity,
      });
    });
  }, []);
  return null;
}
