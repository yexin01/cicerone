/** The fixed points of the trip: the way back to the stay, and on travel days the journey itself. */

import { BedDouble, PlaneLanding, PlaneTakeoff, Navigation } from 'lucide-react';
import { buttonClass, Card } from '../../components/ui/index.ts';
import { googleMapsDirectionsUrl } from '../../../shared/links.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

type Travel = Itinerary['logistics']['arrival'];

const told = (travel: Travel) => Boolean(travel.location.trim() || travel.time.trim());

function TravelLine({
  icon: Icon,
  label,
  travel,
}: {
  icon: typeof PlaneLanding;
  label: string;
  travel: Travel;
}) {
  if (!told(travel)) return null;
  return (
    <div className="flex gap-3 text-sm">
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col">
        <p className="font-semibold break-words">
          {label}
          {travel.time.trim() ? ` at ${travel.time}` : ''}
        </p>
        <p className="break-words text-muted-foreground">
          {[travel.location, travel.reference].filter((v) => v?.trim()).join(' · ')}
        </p>
      </div>
    </div>
  );
}

export function StayCard({
  trip,
  arrivalDay,
  departureDay,
}: {
  trip: Itinerary;
  arrivalDay: boolean;
  departureDay: boolean;
}) {
  const { accommodation, arrival, departure } = trip.logistics;
  const name = accommodation.name.trim();
  const address = accommodation.address.trim();
  const directions =
    name || address
      ? googleMapsDirectionsUrl({
          destination: {
            // Known only by name, it is looked for in the city of the trip and not all over the world.
            name: [name, address || (accommodation.coordinates ? '' : trip.destination)]
              .filter(Boolean)
              .join(', '),
            ...(accommodation.coordinates ? { coordinates: accommodation.coordinates } : {}),
            ...(accommodation.place?.provider === 'google' ? { placeId: accommodation.place.id } : {}),
          },
        })
      : null;
  const arriving = arrivalDay && told(arrival);
  const departing = departureDay && told(departure);
  if (!directions && !arriving && !departing) return null;

  return (
    <Card as="section" aria-labelledby="today-stay" className="flex flex-col gap-3 p-4">
      <h2 id="today-stay" className="text-subheading">
        {arriving || departing ? 'Travel and stay' : 'Your stay'}
      </h2>
      {arriving ? <TravelLine icon={PlaneLanding} label="Arrival" travel={arrival} /> : null}
      {departing ? <TravelLine icon={PlaneTakeoff} label="Departure" travel={departure} /> : null}
      {directions ? (
        <>
          <div className="flex gap-3 text-sm">
            <BedDouble aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-col">
              <p className="font-semibold break-words">{name || 'Your stay'}</p>
              {address ? <p className="break-words text-muted-foreground">{address}</p> : null}
            </div>
          </div>
          <a
            href={directions.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ variant: 'outline' })}
          >
            <Navigation aria-hidden="true" />
            Directions back to your stay
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </>
      ) : null}
    </Card>
  );
}
