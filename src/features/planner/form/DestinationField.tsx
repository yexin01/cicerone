import { CircleAlert } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { PlaceAutocomplete } from '../../places/index.ts';
import type { FormApi } from './formApi.ts';

/** The destination box, with this form's error tied to it. */
export function DestinationField({ form }: { form: FormApi }) {
  const { draft, errors, change } = form;
  const box = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const error = errors.destination;

  // The autocomplete owns its input and takes no error, so the two are linked here.
  useLayoutEffect(() => {
    const input = box.current?.querySelector('input');
    if (!input) return;
    const others = (input.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter((id) => id && id !== errorId);
    const described = [...others, ...(error ? [errorId] : [])].join(' ');
    if (described) input.setAttribute('aria-describedby', described);
    else input.removeAttribute('aria-describedby');
    if (error) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  });

  return (
    <div ref={box} className="flex flex-col gap-1.5">
      <PlaceAutocomplete
        kind="destination"
        label="Destination"
        placeholder="City, region or several places"
        value={draft.destination.name}
        onSelect={({ name, placeId, location, countryCode, ref }) =>
          change({
            destination: {
              name,
              ...(placeId ? { placeId } : {}),
              ...(location ? { location } : {}),
              ...(countryCode ? { countryCode } : {}),
              ...(ref ? { ref } : {}),
            },
          })
        }
      />
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-caption font-medium text-danger"
        >
          <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
    </div>
  );
}
