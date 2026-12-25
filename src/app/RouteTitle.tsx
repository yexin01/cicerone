import { useEffect } from 'react';

const DEFAULT_TITLE = 'Cicerone | AI travel planner';

/**
 * The route's title. Rendered before the page, so a page that knows better (a trip's name) sets
 * its own with `useDocumentTitle` and wins.
 */
export function RouteTitle({ title }: { title: string | null }) {
  useEffect(() => {
    document.title = title ? `${title} | Cicerone` : DEFAULT_TITLE;
  }, [title]);
  return null;
}
