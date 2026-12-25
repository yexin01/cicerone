// Walking-skeleton version: the places workstream (U2b) replaces this file and keeps the props.
import type { ReactNode } from 'react';
import { Badge, Card } from '../../components/ui/index.ts';
import { cn } from '../../components/ui/cn.ts';
import type { PlaceSummary } from '../../../shared/schemas.ts';

export interface PlaceCardProps {
  place: PlaceSummary;
  compact?: boolean;
  /** Buttons such as "Add to day" or "Details". */
  actions?: ReactNode;
}

export function PlaceCard({ place, compact = false, actions }: PlaceCardProps) {
  const credit = place.photo?.attributions?.map((a) => a.name).join(', ');
  // Credits the provider requires beside its content, each once.
  const sources = [
    ...new Set([...(place.attributions ?? []), ...(place.provider === 'google' ? ['Google Maps'] : [])]),
  ];
  return (
    <Card as="article" aria-label={place.name} className={cn('flex flex-col gap-2', compact ? 'p-3' : 'p-4')}>
      {!compact && place.photo ? (
        <figure className="flex flex-col gap-1">
          <img
            src={place.photo.url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="aspect-video w-full rounded-lg bg-muted object-cover"
          />
          {credit ? <figcaption className="text-xs text-muted-foreground">Photo: {credit}</figcaption> : null}
        </figure>
      ) : null}
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="font-semibold text-balance break-words">{place.name}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
          {place.primaryTypeLabel ? <span>{place.primaryTypeLabel}</span> : null}
          {place.rating === undefined ? null : (
            <span className="tabular">
              Rated {place.rating.toFixed(1)}
              {place.userRatingCount === undefined ? '' : ` (${place.userRatingCount})`}
            </span>
          )}
          {place.openNow === undefined ? null : (
            <Badge tone={place.openNow ? 'success' : 'warning'}>
              {place.openNow ? 'Open now' : 'Closed now'}
            </Badge>
          )}
        </p>
        {place.address ? <p className="text-caption text-muted-foreground">{place.address}</p> : null}
        {!compact && place.blurb ? <p className="text-sm">{place.blurb}</p> : null}
        {sources.length > 0 ? <p className="text-xs text-muted-foreground">{sources.join(' · ')}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </Card>
  );
}
