import { useState } from 'react';
import { cn, dayColor } from '../../components/ui/index.ts';
import { coverInitials, coverNumber, safeImageUrl } from './cover.ts';

/** The picture at the top of a trip card: the trip's own image, else a colour for its destination. */
export function TripCover({
  destination,
  imageUrl,
  className,
}: {
  destination: string;
  imageUrl?: string | undefined;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const image = safeImageUrl(imageUrl);
  const color = dayColor(coverNumber(destination));
  return (
    <div
      aria-hidden="true"
      style={{ backgroundColor: color.bg, color: color.fg }}
      className={cn('relative flex shrink-0 items-end overflow-hidden', className)}
    >
      {image && failed !== image ? (
        <img
          src={image}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(image)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <>
          {/* contour lines, like a map */}
          <svg
            className="absolute inset-0 size-full opacity-25"
            viewBox="0 0 200 80"
            preserveAspectRatio="xMidYMid slice"
          >
            <g fill="none" stroke="currentColor" strokeWidth="1">
              {[14, 26, 38, 50, 62, 74].map((r) => (
                <circle key={r} cx="170" cy="14" r={r} />
              ))}
            </g>
          </svg>
          <span className="relative px-4 pb-2 font-mono text-2xl font-bold">
            {coverInitials(destination)}
          </span>
        </>
      )}
    </div>
  );
}
