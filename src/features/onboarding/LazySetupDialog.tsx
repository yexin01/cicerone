/** The setup is only downloaded by those who open it. */

import { Suspense, lazy, useEffect } from 'react';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
import { toast } from '../../components/ui/index.ts';
import type { SetupDialogProps } from './SetupDialog.tsx';

const Dialog = lazy(() => import('./SetupDialog.tsx').then((m) => ({ default: m.SetupDialog })));

export function LazySetupDialog(props: SetupDialogProps) {
  return (
    // a download that fails must not take the page, or the background learner, down with it
    <ErrorBoundary fallback={() => <Unavailable {...props} />}>
      <Suspense fallback={null}>
        <Dialog {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

/** On a first visit nothing was asked for, so nothing is said; opened by hand, it says why. */
function Unavailable({ mode, onClose }: SetupDialogProps) {
  useEffect(() => {
    if (mode !== 'revisit') return;
    toast.error('The questions could not be loaded. Reload the page and try again.');
    onClose();
  }, [mode, onClose]);
  return null;
}
