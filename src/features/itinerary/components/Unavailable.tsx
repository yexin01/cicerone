import { useEffect } from 'react';
import { toast } from '../../../components/ui/index.ts';

/**
 * Stands in for a dialog whose code could not be fetched (offline, or a new version was deployed):
 * says so and leaves the plan as it is.
 */
export function Unavailable({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    toast.error('That could not be opened. Check your connection, then reload the page.', {
      id: 'itinerary-offline',
    });
    onClose();
  }, [onClose]);
  return null;
}
