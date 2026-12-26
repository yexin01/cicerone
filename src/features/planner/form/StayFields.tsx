import { useState } from 'react';
import { Field, Input } from '../../../components/ui/index.ts';
import type { LatLng } from '../../../../shared/schemas.ts';
import { PlaceAutocomplete } from '../../places/index.ts';
import type { DraftStay } from '../model.ts';

/** Name and address of where the travelers sleep. */
export function StayFields({
  stay,
  near,
  onChange,
}: {
  stay: DraftStay;
  near?: LatLng | undefined;
  /** `locating`: the position of the chosen place is still on its way, and is reported when it is there. */
  onChange: (stay: DraftStay, locating: boolean) => void;
}) {
  const [before] = useState(stay);
  return (
    <>
      <PlaceAutocomplete
        kind="place"
        keepsName
        label="Hotel or place you are staying"
        {...(near ? { near } : {})}
        value={stay.name}
        onSelect={({ name, location, ref, resolving }) => {
          // A new name is a new place: the old position no longer applies. The address is the
          // traveler's own text and stays for them to see and change, unless they chose another
          // place while the box still holds the address of the last one.
          const outdated =
            Boolean(location ?? ref) && name !== before.name && stay.address === before.address;
          onChange(
            {
              booked: true,
              name,
              address: outdated ? '' : stay.address,
              ...(location ? { coordinates: location } : {}),
              ...(ref ? { place: ref } : {}),
            },
            resolving === true,
          );
        }}
      />
      <Field label="Address" optional hint="Finds your stay on the map when its name is not enough.">
        <Input
          maxLength={300}
          value={stay.address}
          onChange={(event) => {
            const { coordinates, ...words } = stay;
            // without a place, the position was found by the address that is being changed
            const position = stay.place && coordinates ? { coordinates } : {};
            onChange({ ...words, ...position, address: event.target.value }, false);
          }}
        />
      </Field>
    </>
  );
}
