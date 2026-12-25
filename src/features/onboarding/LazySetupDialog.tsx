/** The setup is only downloaded by those who open it. */

import { Suspense, lazy } from 'react';
import type { SetupDialogProps } from './SetupDialog.tsx';

const Dialog = lazy(() => import('./SetupDialog.tsx').then((m) => ({ default: m.SetupDialog })));

export function LazySetupDialog(props: SetupDialogProps) {
  return (
    <Suspense fallback={null}>
      <Dialog {...props} />
    </Suspense>
  );
}
