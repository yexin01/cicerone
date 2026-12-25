import { useEffect, useState } from 'react';
import { toast } from '../components/ui/toast.ts';
import { usePlanningNow } from './planning.ts';
import { watchForUpdate } from './updates.ts';

/** Makes the app installable and offers a newer build once the browser has downloaded it. */
export function AppUpdates() {
  const [reload, setReload] = useState<(() => void) | null>(null);
  const planning = usePlanningNow();

  useEffect(() => {
    // the development server has no worker
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    return watchForUpdate(navigator.serviceWorker, (next) => setReload(() => next));
  }, []);

  useEffect(() => {
    // not now: a reload would throw away the plan being made
    if (!reload || planning) return;
    const id = toast.info('A new version of Cicerone is ready', {
      id: 'app-update',
      description: 'Your trips stay as they are.',
      action: { label: 'Reload', onClick: reload },
      duration: Infinity,
    });
    return () => toast.dismiss(id);
  }, [reload, planning]);
  return null;
}
