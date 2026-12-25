import { QueryClientProvider } from '@tanstack/react-query';
import { LazyMotion, MotionConfig } from 'motion/react';
import type { ReactNode } from 'react';
import { ConfirmHost } from '../components/ui/ConfirmHost.tsx';
import { loadMotionFeatures } from '../components/ui/motionFeatures.ts';
import { Toaster } from '../components/ui/Toaster.tsx';
import { queryClient } from './queryClient.ts';
import { ThemeProvider } from './ThemeProvider.tsx';

/** Everything a screen may rely on: server state, theme, motion, toasts and confirmations. */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <LazyMotion features={loadMotionFeatures}>
          <MotionConfig reducedMotion="user">
            {children}
            <Toaster />
            <ConfirmHost />
          </MotionConfig>
        </LazyMotion>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
