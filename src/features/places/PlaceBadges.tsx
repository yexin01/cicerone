import { Star } from 'lucide-react';
import { Badge } from '../../components/ui/index.ts';
import type { PlaceSummary } from '../../../shared/schemas.ts';

export function Rating({ rating, count }: { rating: number; count?: number | undefined }) {
  const votes = count === undefined ? undefined : count.toLocaleString('en');
  return (
    <span className="tabular inline-flex items-center gap-1 whitespace-nowrap">
      <Star aria-hidden="true" className="size-3.5 fill-warning text-warning" />
      <span aria-hidden="true">
        {rating.toFixed(1)}
        {votes === undefined ? '' : ` (${votes})`}
      </span>
      <span className="sr-only">
        Rated {rating.toFixed(1)} out of 5{votes === undefined ? '' : ` from ${votes} reviews`}
      </span>
    </span>
  );
}

/** Closed for good or for now outranks what the clock says. */
export function StatusBadge({ place }: { place: Pick<PlaceSummary, 'openNow' | 'businessStatus'> }) {
  if (place.businessStatus === 'closed_permanently') return <Badge tone="danger">Permanently closed</Badge>;
  if (place.businessStatus === 'closed_temporarily') return <Badge tone="warning">Temporarily closed</Badge>;
  if (place.openNow === undefined) return null;
  return (
    <Badge tone={place.openNow ? 'success' : 'warning'}>{place.openNow ? 'Open now' : 'Closed now'}</Badge>
  );
}
