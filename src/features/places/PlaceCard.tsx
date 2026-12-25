import { useState, type FocusEvent, type ReactNode } from 'react';
import { Badge, Card, cn } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { formatDistance } from '../../../shared/format.ts';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { GooglePlace } from './GooglePlace.tsx';
import { Photo, PhotoCredit, PhotoImage } from './PlacePhotos.tsx';
import { Rating, StatusBadge } from './PlaceBadges.tsx';
import { priceLevelLabel, sourcesOf } from './placeFacts.ts';

export interface PlaceCardProps {
  place: PlaceSummary;
  compact?: boolean;
  /** Buttons such as "Add to day" or "Details". */
  actions?: ReactNode;
  /** Straight-line distance from whatever is being searched around. */
  distanceMeters?: number;
  /** Our own remark about this place, e.g. that it suits the traveler. */
  note?: ReactNode;
  /** Not matched to a real place. Assumed for a place without an id. */
  unverified?: boolean;
  /**
   * Where only Google may show Google's details, put Google's component on the card. It is billed
   * each time it appears, so ask for it only where the card cannot do without.
   */
  googleDetails?: boolean;
}

export function PlaceCard(props: PlaceCardProps) {
  return props.place.provider === 'google' ? <GoogleCard {...props} /> : <OwnCard {...props} />;
}

function GoogleCard({ googleDetails = false, ...props }: PlaceCardProps) {
  const { status, placeDetailsUi, googleMaps } = useCapabilities();
  // Until the server has said which terms apply, the stricter ones do.
  if (status === 'ready' && placeDetailsUi === 'api') return <OwnCard {...props} />;
  // Our own label and the position, whatever else may have come along.
  const { provider, id, name, location } = props.place;
  return (
    <OwnCard {...props} place={{ provider, id, name, ...(location ? { location } : {}) }}>
      {googleDetails && googleMaps ? (
        <GooglePlace apiKey={googleMaps.browserKey} placeId={id} label={name} variant="compact" />
      ) : null}
    </OwnCard>
  );
}

/** Lights up this place's pin while the pointer or the focus is on its card. */
function highlightPin(id: string, on: boolean): void {
  const { previewPlaces, setPreviewPlaces } = useUiStore.getState();
  if (!previewPlaces?.places.some((place) => place.id === id)) return;
  if (!on && previewPlaces.activeId !== id) return;
  const { source, places } = previewPlaces;
  setPreviewPlaces({ source, places, ...(on ? { activeId: id } : {}) });
}

function OwnCard({
  place,
  compact = false,
  actions,
  distanceMeters,
  note,
  unverified = !place.id,
  children,
}: PlaceCardProps & { children?: ReactNode }) {
  const units = useDistanceUnits();
  const active = useUiStore((s) => s.previewPlaces?.activeId === place.id);
  const [broken, setBroken] = useState<string | null>(null);
  const photo = place.photo && place.photo.url !== broken ? place.photo : undefined;
  const price = priceLevelLabel(place.priceLevel);
  const sources = sourcesOf(place);
  const hasFacts = Boolean(place.primaryTypeLabel || price) || place.rating !== undefined;
  const hasStatus = place.openNow !== undefined || (place.businessStatus ?? 'operational') !== 'operational';

  const leave = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) highlightPin(place.id, false);
  };

  return (
    <Card
      as="article"
      aria-label={place.name}
      onPointerEnter={() => highlightPin(place.id, true)}
      onPointerLeave={() => highlightPin(place.id, false)}
      onFocus={() => highlightPin(place.id, true)}
      onBlur={leave}
      className={cn(
        'flex flex-col gap-2 transition-[border-color]',
        compact ? 'p-3' : 'p-4',
        unverified && 'border-dashed border-border-strong',
        active && 'border-primary',
      )}
    >
      {!compact && photo ? <Photo photo={photo} width={640} imageClassName="aspect-video w-full" /> : null}
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 font-semibold text-balance break-words">{place.name}</span>
            {distanceMeters === undefined ? null : (
              <span className="tabular shrink-0 text-caption text-muted-foreground">
                {formatDistance(distanceMeters, units)}
              </span>
            )}
          </p>
          {hasFacts ? (
            <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption text-muted-foreground">
              {place.primaryTypeLabel ? <span>{place.primaryTypeLabel}</span> : null}
              {place.rating === undefined ? null : (
                <Rating rating={place.rating} count={place.userRatingCount} />
              )}
              {price ? <span>{price}</span> : null}
            </p>
          ) : null}
          {hasStatus || note || unverified ? (
            <p className="flex flex-wrap items-center gap-1.5">
              <StatusBadge place={place} />
              {unverified ? <Badge variant="outline">Not verified</Badge> : null}
              {note}
            </p>
          ) : null}
          {place.address ? (
            <p className={cn('text-caption text-muted-foreground', compact && 'line-clamp-2')}>
              {place.address}
            </p>
          ) : null}
        </div>
        {compact && photo ? (
          <PhotoImage
            photo={photo}
            width={160}
            className="size-16 shrink-0"
            onBroken={() => setBroken(photo.url)}
          />
        ) : null}
      </div>
      {!compact && place.blurb ? <p className="text-sm">{place.blurb}</p> : null}
      {children}
      {compact && photo ? <PhotoCredit as="p" photo={photo} /> : null}
      {sources.length > 0 ? <p className="text-xs text-muted-foreground">{sources.join(' · ')}</p> : null}
      {actions ? <div className="flex flex-wrap gap-2 pt-0.5">{actions}</div> : null}
    </Card>
  );
}
