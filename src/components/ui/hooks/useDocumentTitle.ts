import { useEffect } from 'react';

const APP_NAME = 'Cicerone';

/** Sets the tab title to "<title> | Cicerone". Pass nothing while the title is still loading. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (title) document.title = `${title} | ${APP_NAME}`;
  }, [title]);
}
