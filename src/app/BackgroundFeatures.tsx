import { CloudSync } from '../features/auth/index.ts';
import { OnboardingGate } from '../features/onboarding/index.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';

/** Features that run beside every screen. A failure in one never takes the app down. */
export function BackgroundFeatures() {
  return (
    <>
      <ErrorBoundary fallback={() => null}>
        <CloudSync />
      </ErrorBoundary>
      <ErrorBoundary fallback={() => null}>
        <OnboardingGate />
      </ErrorBoundary>
    </>
  );
}
