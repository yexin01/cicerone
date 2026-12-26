/** One place found in an import: keep it or not, and see (or pick) what it was matched to. */

import { MapPin, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Checkbox, ExternalLink } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { googleMapsPlaceUrl } from '../../../shared/links.ts';
import type { LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { PlaceAutocomplete, PlaceCard, type PlaceSelection } from '../places/index.ts';
import type { ReviewRow } from './places.ts';

export interface PlaceRowProps {
  review: ReviewRow;
  /** Where to search around when matching by hand. */
  near?: LatLng;
  onToggle: () => void;
  onMatch: (place: PlaceSummary) => void;
}

export function PlaceRow({ review, near, onToggle, onMatch }: PlaceRowProps) {
  const { extracted, chosen, already, far } = review;
  const { place, location, around, note } = extracted;
  const planned =
    already?.kind === 'planned' ? (
      <Badge tone="success">In your plan, day {already.day}</Badge>
    ) : already ? (
      <Badge tone="success">Already saved</Badge>
    ) : far ? (
      <Badge>Far from this trip</Badge>
    ) : null;
  return (
    <li className="flex min-w-0 gap-3 py-3 first:pt-0 last:pb-0">
      <Checkbox
        label={extracted.name}
        hideLabel
        checked={chosen}
        onCheckedChange={onToggle}
        className="shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {place ? (
          <Match place={place} name={extracted.name} note={note} badge={planned} />
        ) : (
          <>
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-semibold break-words">{extracted.name}</p>
              {note ? <p className="line-clamp-3 text-caption break-words">{note}</p> : null}
              <p className="flex flex-wrap items-center gap-1.5">
                {planned}
                {location ? (
                  <Badge tone="info" icon={<MapPin aria-hidden="true" />}>
                    Pinned where your source puts it
                  </Badge>
                ) : (
                  <Badge tone="warning">Not found on the map yet</Badge>
                )}
                {extracted.city ? (
                  <span className="text-caption text-muted-foreground">{extracted.city}</span>
                ) : null}
              </p>
            </div>
            <FindOnMap name={extracted.name} near={location ?? around ?? near} onMatch={onMatch} />
          </>
        )}
      </div>
    </li>
  );
}

const plain = (value: string) => value.trim().toLocaleLowerCase();

/** The place it was matched to, with what the source said about it. */
function Match({
  place,
  name,
  note,
  badge,
}: {
  place: PlaceSummary;
  name: string;
  note: string | undefined;
  badge: ReactNode;
}) {
  const { status, placeDetailsUi, googleMaps } = useCapabilities();
  const [details, setDetails] = useState(false);
  const google = place.provider === 'google';
  // Unless the server says our own cards may show Google's words, only the source's name is shown.
  const ours = google && !(status === 'ready' && placeDetailsUi === 'api');
  const shown: PlaceSummary = ours ? { ...place, name } : { ...place };
  // whether it is open this minute says nothing about a trip
  delete shown.openNow;
  const mapsUrl = google
    ? (place.googleMapsUri ??
      googleMapsPlaceUrl({
        name,
        placeId: place.id,
        ...(place.location ? { coordinates: place.location } : {}),
      }))
    : undefined;
  const another = plain(shown.name) !== plain(name);
  return (
    <PlaceCard
      compact
      place={shown}
      googleDetails={details}
      note={
        badge || note || another ? (
          <>
            {badge}
            {another ? (
              <span className="basis-full text-caption break-words text-muted-foreground">
                Your source calls it “{name}”
              </span>
            ) : null}
            {note ? <span className="line-clamp-3 basis-full text-caption break-words">{note}</span> : null}
          </>
        ) : undefined
      }
      actions={
        google ? (
          <>
            {ours && googleMaps && !details ? (
              <Button size="sm" variant="ghost" onClick={() => setDetails(true)}>
                Show Google details
              </Button>
            ) : null}
            {mapsUrl ? (
              <ExternalLink href={mapsUrl} className="text-sm">
                Open in Google Maps
              </ExternalLink>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

function FindOnMap({
  name,
  near,
  onMatch,
}: {
  name: string;
  near: LatLng | undefined;
  onMatch: (place: PlaceSummary) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState(name);

  const choose = (selection: PlaceSelection) => {
    setText(selection.name);
    const { ref, location, resolving } = selection;
    if (!ref || resolving) return;
    onMatch({ provider: ref.provider, id: ref.id, name: selection.name, ...(location ? { location } : {}) });
    setSearching(false);
  };

  if (!searching) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        leadingIcon={<Search aria-hidden="true" className="size-4" />}
        aria-label={`Find on the map: ${name}`}
        onClick={() => setSearching(true)}
      >
        Find on the map
      </Button>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <PlaceAutocomplete
        kind="place"
        label={`Find ${name} on the map`}
        value={text}
        {...(near ? { near } : {})}
        onSelect={choose}
        matchOnly
        searchImmediately
      />
      <Button size="sm" variant="ghost" className="self-start" onClick={() => setSearching(false)}>
        Keep it as written
      </Button>
    </div>
  );
}
