import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, vi } from 'vitest';
import type * as ConfirmModule from '../components/ui/confirm.ts';
import { installDomEnvironment, resetDomEnvironment } from '../components/ui/testing/environment.ts';
import type * as ToastModule from '../components/ui/toast.ts';

installDomEnvironment();
// Lazy chunks are compiled on first use, which can take more than the default second on a busy machine.
configure({ asyncUtilTimeout: 5000 });
// animations finish at once, so nothing waits on frames that jsdom never paints
MotionGlobalConfig.skipAnimations = true;

afterEach(async () => {
  cleanup();
  resetDomEnvironment();
  if (typeof window === 'undefined') return;
  // toasts and confirm() live outside React. Loaded here, after the test, so that this file never
  // imports app modules before a test has had the chance to mock them.
  const { toast } = await vi.importActual<typeof ToastModule>('../components/ui/toast.ts');
  const { resetConfirm } = await vi.importActual<typeof ConfirmModule>('../components/ui/confirm.ts');
  toast.dismiss();
  resetConfirm();
});
