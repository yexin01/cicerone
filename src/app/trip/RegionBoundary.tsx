import type { ReactNode } from 'react';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { ErrorBoundary } from '../ErrorBoundary.tsx';

/** One part of a screen may fail without taking the rest of the trip with it. */
export function RegionBoundary({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={({ reset }) => (
        <div className="p-3">
          <ErrorState
            compact
            title={`${name} could not be shown`}
            message="Something went wrong in this part of the page. The rest still works."
            onRetry={reset}
          />
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
