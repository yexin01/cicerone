import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState, type ComponentProps } from 'react';
import { ExternalLink, IconButton, cn } from '../../components/ui/index.ts';
import { placePhotoUrl } from '../../lib/api/endpoints.ts';
import { API_PATHS } from '../../../shared/api.ts';
import { wikimediaImageCredit } from '../../../shared/links.ts';
import type { PlacePhoto } from '../../../shared/schemas.ts';

/** Photos served by our proxy come in the width asked for; others are used as they are. */
function sized(url: string, width: number): string {
  if (!url.startsWith(`${API_PATHS.placesPhoto}?`)) return url;
  const ref = new URLSearchParams(url.slice(url.indexOf('?'))).get('ref');
  return ref ? placePhotoUrl(ref, width) : url;
}

/** Who to credit under a photo: the authors the provider names, else the page that names them. */
export function PhotoCredit({
  photo,
  as: Element = 'figcaption',
  className,
}: {
  photo: PlacePhoto;
  as?: 'figcaption' | 'p';
  className?: string;
}) {
  const page = wikimediaImageCredit(photo.url);
  const credits = photo.attributions?.length ? photo.attributions : page ? [page] : [];
  if (credits.length === 0) return null;
  return (
    <Element className={cn('flex flex-wrap gap-x-1 text-xs text-muted-foreground', className)}>
      Photo:
      {credits.map((credit, index) => (
        <span key={`${index}:${credit.name}`}>
          {credit.url ? (
            <ExternalLink href={credit.url} showHost={false} className="text-muted-foreground">
              {credit.name}
            </ExternalLink>
          ) : (
            credit.name
          )}
        </span>
      ))}
    </Element>
  );
}

/** The decorative image itself. `onBroken` lets the caller drop what belongs to it. */
export function PhotoImage({
  photo,
  width,
  className,
  onBroken,
}: {
  photo: PlacePhoto;
  width: number;
  className: string;
  onBroken: () => void;
}) {
  return (
    <img
      src={sized(photo.url, width)}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={onBroken}
      className={cn('rounded-lg bg-muted object-cover', className)}
    />
  );
}

/** A decorative photo with its credit; nothing at all when the picture cannot be loaded. */
export function Photo({
  photo,
  width,
  className,
  imageClassName,
  ...props
}: {
  photo: PlacePhoto;
  width: number;
  imageClassName: string;
} & ComponentProps<'figure'>) {
  const [broken, setBroken] = useState<string | null>(null);
  if (broken === photo.url) return null;
  return (
    <figure {...props} className={cn('flex min-w-0 flex-col gap-1', className)}>
      <PhotoImage
        photo={photo}
        width={width}
        className={imageClassName}
        onBroken={() => setBroken(photo.url)}
      />
      <PhotoCredit photo={photo} />
    </figure>
  );
}

/** A strip of photos that scrolls by touch, by arrow keys once focused, and by its two buttons. */
export function PhotoStrip({ photos, name }: { photos: PlacePhoto[]; name: string }) {
  const strip = useRef<HTMLUListElement>(null);
  const [edge, setEdge] = useState<'start' | 'middle' | 'end'>('start');
  const many = photos.length > 1;
  const step = (direction: 1 | -1) =>
    strip.current?.scrollBy({ left: direction * strip.current.clientWidth * 0.9, behavior: 'smooth' });
  const scrolled = () => {
    const list = strip.current;
    if (!list) return;
    const rest = list.scrollWidth - list.clientWidth - list.scrollLeft;
    setEdge(list.scrollLeft < 8 ? 'start' : rest < 8 ? 'end' : 'middle');
  };
  return (
    <div className="relative">
      <ul
        ref={strip}
        aria-label={`Photos of ${name}`}
        // focusable so the keyboard can scroll it
        tabIndex={many ? 0 : undefined}
        onScroll={scrolled}
        className="flex snap-x snap-mandatory scrollbar-thin gap-2 overflow-x-auto rounded-lg"
      >
        {photos.map((photo, index) => (
          <li
            key={`${index}:${photo.url}`}
            className={cn('shrink-0 snap-start', many ? 'w-[88%]' : 'w-full')}
          >
            <Photo photo={photo} width={800} imageClassName="aspect-3/2 w-full" />
          </li>
        ))}
      </ul>
      {many ? (
        <div className="pointer-events-none absolute inset-x-1.5 top-1/3 hidden justify-between sm:flex">
          <IconButton
            label="Previous photo"
            size="sm"
            tooltip={false}
            variant="outline"
            className={cn('pointer-events-auto shadow-md', edge === 'start' && 'invisible')}
            onClick={() => step(-1)}
          >
            <ChevronLeft aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Next photo"
            size="sm"
            tooltip={false}
            variant="outline"
            className={cn('pointer-events-auto shadow-md', edge === 'end' && 'invisible')}
            onClick={() => step(1)}
          >
            <ChevronRight aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}
