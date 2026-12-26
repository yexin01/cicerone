/** The facts to have in your head on arrival. */

import type { ReactNode } from 'react';
import { useNow } from '../../lib/hooks/useNow.ts';
import { tripDateRange } from '../../lib/trip/selectors.ts';
import { formatDuration } from '../../../shared/format.ts';
import { knownTimeZone } from '../../../shared/storage.ts';
import type { DestinationBrief, Itinerary } from '../../../shared/schemas.ts';
import { deviceTimeZone, instantOf, wallTime, zoneDifference } from '../today/clock.ts';
import { CurrencyConverter } from './CurrencyConverter.tsx';
import { Lines, Section } from './Section.tsx';

/** How the destination's clock stands to this device's, during the trip when it is still ahead. */
function difference(zone: string, start: string | undefined, now: Date): string {
  const tripStart = start ? instantOf(start, 12 * 60, zone) : now;
  const at = tripStart.getTime() > now.getTime() ? tripStart : now;
  const minutes = zoneDifference(zone, deviceTimeZone(), at);
  if (minutes === 0) return 'Same time as your device';
  return `${formatDuration(Math.abs(minutes))} ${minutes > 0 ? 'ahead of' : 'behind'} your device`;
}

/** Each number in the text becomes something a phone can dial, "2251-4242" as the one number it is. */
function Dialable({ text }: { text: string }) {
  return text.split(/(\d[\d-]*\d)/).map((part, i) =>
    i % 2 === 1 ? (
      <a
        key={i}
        href={`tel:${part.replaceAll('-', '')}`}
        className="touch-target font-semibold text-primary underline"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

type OtherCountry = NonNullable<DestinationBrief['otherCountries']>[number];

/** What changes on the other side of a border, in one entry. */
function OtherCountryFacts({ country }: { country: OtherCountry }) {
  const { currency, plugTypes, drivingSide, emergencyNumber } = country;
  const changes = [
    currency ? `${currency.name ?? currency.code}${currency.name ? ` (${currency.code})` : ''}` : undefined,
    plugTypes?.length ? `Power type ${plugTypes.join(', ')}` : undefined,
    drivingSide ? `Driving on the ${drivingSide}` : undefined,
  ].filter(Boolean);
  return (
    <Fact label={`In ${country.countryName}`}>
      {changes.join(' · ')}
      <span className="block">
        {emergencyNumber ? (
          <>
            Emergency <Dialable text={emergencyNumber} />
          </>
        ) : (
          'Emergency number not confirmed'
        )}
      </span>
    </Fact>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export function AtAGlance({
  id,
  trip,
  brief,
  pending,
  home,
}: {
  id: string;
  trip: Itinerary;
  brief: DestinationBrief | undefined;
  pending: boolean;
  home: string | undefined;
}) {
  const now = useNow(60_000);
  const zone = knownTimeZone(trip.timeZone) ?? knownTimeZone(brief?.timeZone);
  const currency = brief?.currency;
  const power = [
    brief?.plugTypes?.length ? `Type ${brief.plugTypes.join(', ')}` : undefined,
    brief?.voltage,
  ].filter(Boolean);

  return (
    <Section id={id} title="At a glance">
      {pending ? <Lines count={5} label="Gathering the country facts" /> : null}
      <dl className="flex flex-col divide-y divide-border">
        {brief?.countryName ? <Fact label="Country">{brief.countryName}</Fact> : null}
        {brief?.languages?.length ? <Fact label="Languages">{brief.languages.join(', ')}</Fact> : null}
        {zone ? (
          <Fact label="Time">
            <span className="tabular">{wallTime(now, zone)}</span> there now
            <span className="block text-caption text-muted-foreground">
              {difference(zone, tripDateRange(trip)?.start, now)} ({zone.replace(/_/g, ' ')})
            </span>
          </Fact>
        ) : null}
        {currency ? (
          <Fact label="Currency">
            {[
              currency.name,
              currency.symbol && currency.symbol !== currency.code ? currency.symbol : undefined,
            ]
              .filter(Boolean)
              .join(' ')}{' '}
            ({currency.code})
          </Fact>
        ) : null}
        {power.length > 0 ? <Fact label="Power">{power.join(' · ')}</Fact> : null}
        {brief?.drivingSide ? <Fact label="Driving">On the {brief.drivingSide}</Fact> : null}
        {brief?.emergencyNumber ? (
          <Fact label="Emergency">
            <Dialable text={brief.emergencyNumber} />
          </Fact>
        ) : brief?.countryName ? (
          // the country is known and its number is not: a missing row would look like an oversight
          <Fact label="Emergency">
            We could not confirm a number. Ask your hotel or host when you arrive.
          </Fact>
        ) : null}
        {brief?.otherCountries?.map((country) => (
          <OtherCountryFacts key={country.countryCode} country={country} />
        ))}
        {brief?.tipping ? <Fact label="Tipping">{brief.tipping}</Fact> : null}
      </dl>
      {currency ? <CurrencyConverter currency={currency} home={home} /> : null}
    </Section>
  );
}
