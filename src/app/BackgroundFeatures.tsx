import { CloudSync } from '../features/auth/index.ts';
import { OnboardingGate } from '../features/onboarding/index.ts';
import { AppUpdates } from './AppUpdates.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { PlanningGuard } from './PlanningGuard.tsx';
import { TripLeftovers } from './TripLeftovers.tsx';

/** Features that run beside every screen. A failure in one never takes the app down. */
export function BackgroundFeatures() {
  return (
    <>
      <ErrorBoundary fallback={() => null}>
        <AppUpdates />
      </ErrorBoundary>
      <ErrorBoundary fallback={() => null}>
        <PlanningGuard />
      </ErrorBoundary>
      <ErrorBoundary fallback={() => null}>
        <TripLeftovers />
      </ErrorBoundary>
      <ErrorBoundary fallback={() => null}>
        <CloudSync />
      </ErrorBoundary>
      <ErrorBoundary fallback={() => null}>
        <OnboardingGate />
      </ErrorBoundary>
    </>
  );
}
