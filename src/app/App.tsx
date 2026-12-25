import { StrictMode } from 'react';
import { AppProviders } from './AppProviders.tsx';
import { BackgroundFeatures } from './BackgroundFeatures.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { ErrorScreen } from './ErrorScreen.tsx';
import { AppRoutes } from './routes.tsx';
import { AppShell } from './shell/AppShell.tsx';
import { AccountSlot, BannerSlot, StatusSlot } from './slots.tsx';

export default function App() {
  return (
    <StrictMode>
      <ErrorBoundary fallback={({ error }) => <ErrorScreen error={error} fullPage />}>
        <AppProviders>
          <AppShell status={<StatusSlot />} account={<AccountSlot />} banner={<BannerSlot />}>
            <AppRoutes />
          </AppShell>
          <BackgroundFeatures />
        </AppProviders>
      </ErrorBoundary>
    </StrictMode>
  );
}
