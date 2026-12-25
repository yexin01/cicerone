/**
 * "Print or save as PDF" opens the print page and then the browser's print dialog. Opening the page
 * by its address (or reloading it) must not, so the wish is kept in memory only.
 */

let pending: string | null = null;

export const requestPrint = (tripId: string): void => {
  pending = tripId;
};
export const printRequested = (tripId: string): boolean => pending === tripId;
export const printStarted = (): void => {
  pending = null;
};
