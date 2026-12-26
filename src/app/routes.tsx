import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { Route, Switch, useLocation } from 'wouter';
import { createArrivalTracker } from './arrivalTracker.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { ErrorScreen } from './ErrorScreen.tsx';
import { PageSkeleton } from './PageSkeleton.tsx';
import { RouteArrival } from './RouteArrival.tsx';
import { reloadForPage } from './reloadForPage.ts';
import { RouteTitle } from './RouteTitle.tsx';
import { startScrollMemory } from './scrollMemory.ts';

interface RouteEntry {
  path: string;
  /** Tab title ("<title> | Cicerone"); null keeps the app's own. */
  title: string | null;
  page: ComponentType;
}

const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((module) => ({ default: module[name] }), reloadForPage));

const routes: RouteEntry[] = [
  { path: '/', title: null, page: page(() => import('./pages/HomePage.tsx'), 'HomePage') },
  { path: '/plan', title: 'New trip', page: page(() => import('./pages/PlanPage.tsx'), 'PlanPage') },
  { path: '/trips', title: 'My trips', page: page(() => import('./pages/TripsPage.tsx'), 'TripsPage') },
  { path: '/trip/:id', title: 'Trip', page: page(() => import('./pages/TripPage.tsx'), 'TripPage') },
  { path: '/trip/:id/today', title: 'Today', page: page(() => import('./pages/TodayPage.tsx'), 'TodayPage') },
  { path: '/trip/:id/print', title: 'Print', page: page(() => import('./pages/PrintPage.tsx'), 'PrintPage') },
  { path: '/import', title: 'Import', page: page(() => import('./pages/ImportPage.tsx'), 'ImportPage') },
  { path: '/profile', title: 'Profile', page: page(() => import('./pages/ProfilePage.tsx'), 'ProfilePage') },
  {
    path: '/shared/:token',
    title: 'Shared trip',
    page: page(() => import('./pages/SharedTripPage.tsx'), 'SharedTripPage'),
  },
  {
    path: '/s',
    title: 'Shared trip',
    page: page(() => import('./pages/LinkSharePage.tsx'), 'LinkSharePage'),
  },
  // The component gallery exists only in development builds; production drops the import.
  ...(import.meta.env.DEV
    ? [
        {
          path: '/dev/ui',
          title: 'UI kit',
          page: page(() => import('./dev/GalleryPage.tsx'), 'GalleryPage'),
        },
        {
          path: '/dev/ui/workspace',
          title: 'Workspace demo',
          page: page(() => import('./dev/WorkspaceDemoPage.tsx'), 'WorkspaceDemoPage'),
        },
      ]
    : []),
];

const notFound: RouteEntry = {
  path: '*',
  title: 'Page not found',
  page: page(() => import('./pages/NotFoundPage.tsx'), 'NotFoundPage'),
};

function RoutePage({ route }: { route: RouteEntry }) {
  const Page = route.page;
  return (
    <>
      <RouteTitle title={route.title} />
      <Page />
    </>
  );
}

export function AppRoutes() {
  const [path] = useLocation();
  const [tracker] = useState(createArrivalTracker);
  useEffect(() => startScrollMemory(), []);

  return (
    <ErrorBoundary resetKey={path} fallback={({ error }) => <ErrorScreen error={error} />}>
      <Suspense fallback={<PageSkeleton />}>
        <Switch>
          {routes.map((route) => (
            <Route key={route.path} path={route.path}>
              <RoutePage key={path} route={route} />
            </Route>
          ))}
          <Route>
            <RoutePage key={path} route={notFound} />
          </Route>
        </Switch>
        <RouteArrival key={path} path={path} tracker={tracker} />
      </Suspense>
    </ErrorBoundary>
  );
}
