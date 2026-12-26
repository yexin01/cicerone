/** The setup is only downloaded by those who open it. */

import { useEffect } from 'react';
import { onDemand, toast } from '../../components/ui/index.ts';
import type { SetupDialogProps } from './SetupDialog.tsx';

/** On a first visit nothing was asked for, so nothing is said; opened by hand, it says why. */
function Unavailable({ mode, onClose }: SetupDialogProps) {
  useEffect(() => {
    if (mode !== 'revisit') return;
    toast.error('The questions could not be loaded. Reload the page and try again.');
    onClose();
  }, [mode, onClose]);
  return null;
}

export const LazySetupDialog = onDemand<SetupDialogProps>(
  () => import('./SetupDialog.tsx').then((module) => module.SetupDialog),
  { Unavailable },
);
