/** The dialogs of the timeline, each in a chunk of its own. */

export const dialogChunks = {
  add: () => import('./AddStopDialog.tsx'),
  move: () => import('./MoveStopDialog.tsx'),
  match: () => import('./FindPlaceDialog.tsx'),
};

/** Fetched while there is a connection, so that editing keeps working when it goes. */
export function preloadDialogs(): void {
  // A failure is reported when the dialog is actually asked for.
  for (const load of Object.values(dialogChunks)) load().catch(() => undefined);
}
