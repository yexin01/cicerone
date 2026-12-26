import { useEffect, useState } from 'react';
import { Collapsible, LoadingBlock, useMediaQuery } from '../../../components/ui/index.ts';
import { useTrip, useTripMeta } from '../../../lib/stores/trips.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ShareOptions } from '../../../../shared/share.ts';
import { privateContents } from '../model/privacy.ts';
import { buildShareLink, type ShareLink } from '../model/shareLink.ts';
import { CloudSection } from './CloudSection.tsx';
import { LinkSection } from './LinkSection.tsx';
import { PrivacyChoices } from './PrivacyChoices.tsx';
import { SharePreview } from './SharePreview.tsx';

interface MadeLink {
  trip: Itinerary;
  options: ShareOptions;
  link: ShareLink;
}

/** The last link made. Making one takes a moment, so it may still be that of the choices before. */
function useMadeLink(trip: Itinerary | undefined, options: ShareOptions): MadeLink | null {
  const [made, setMade] = useState<MadeLink | null>(null);
  useEffect(() => {
    if (!trip) return;
    let wanted = true;
    void buildShareLink(trip, options, window.location.origin).then((link) => {
      if (wanted) setMade({ trip, options, link });
    });
    return () => {
      wanted = false;
    };
  }, [trip, options]);
  return made;
}

export function ShareBody({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const ephemeral = useTripMeta(tripId)?.ephemeral === true;
  // Private things are off every time: nothing is included because it was once before.
  const [options, setOptions] = useState<ShareOptions>({});
  const wide = useMediaQuery('(min-width: 1024px)');
  const made = useMadeLink(trip, options);
  if (!trip) return null;

  const found = privateContents(trip);
  // A link with other choices than those on screen is not offered, not even for a moment.
  const link = made?.trip === trip && made.options === options ? made.link : null;
  const preview = made ? (
    <SharePreview trip={made.link.shared} stayHidden={found.stay && !made.options.includeLogistics} />
  ) : (
    <LoadingBlock label="Preparing the preview" />
  );

  return (
    <div className="flex flex-col gap-6 text-sm lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:items-start">
      <div className="flex min-w-0 flex-col gap-5">
        <PrivacyChoices found={found} options={options} onChange={setOptions} />
        <LinkSection trip={trip} options={options} link={link} />
      </div>
      {wide ? (
        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <p aria-hidden="true" className="eyebrow mb-2">
            What they will see
          </p>
          {/* Focusable, so that the keyboard can scroll it. */}
          <div
            role="region"
            aria-label="What they will see"
            tabIndex={0}
            className="max-h-[min(30rem,calc(85dvh-12rem))] overflow-y-auto rounded-xl border border-border bg-surface p-4"
          >
            {preview}
          </div>
        </div>
      ) : (
        <Collapsible
          title="Preview what they will see"
          triggerClassName="rounded-lg border border-border-strong px-3"
          contentClassName="pt-3"
        >
          <div className="rounded-xl border border-border bg-surface p-3">{preview}</div>
        </Collapsible>
      )}
      {/* A shared trip being passed on has no account copy to hang a short link on. */}
      {ephemeral ? null : <CloudSection tripId={tripId} trip={trip} options={options} />}
    </div>
  );
}
