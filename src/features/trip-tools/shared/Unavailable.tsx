/** Stands in for a part of the app whose code could not be downloaded. */

import { Callout } from '../../../components/ui/index.ts';

export function Unavailable() {
  return (
    <Callout tone="warning" live>
      This part of Cicerone could not be loaded. Check your connection, then close this and try again.
    </Callout>
  );
}
