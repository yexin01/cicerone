// Walking-skeleton version: the places workstream (U2b) replaces this file and keeps the props.
import { useState } from 'react';
import { Combobox, Field } from '../../components/ui/index.ts';
import { useAutocomplete } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import type { LatLng, PlaceRef } from '../../../shared/schemas.ts';

export interface PlaceSelection {
  name: string;
  placeId?: string;
  location?: LatLng;
  countryCode?: string;
  ref?: PlaceRef;
}

export interface PlaceAutocompleteProps {
  /** `destination` = cities, regions and countries; `place` = anything, biased towards `near`. */
  kind: 'destination' | 'place';
  /** The text in the box. */
  value: string;
  /**
   * Reports every change of the value: typed text as `{ name }` alone, a chosen suggestion with its
   * ids and position. Free text is therefore always accepted.
   */
  onSelect: (selection: PlaceSelection) => void;
  near?: LatLng;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
}

export function PlaceAutocomplete({
  kind,
  value,
  onSelect,
  near,
  label,
  placeholder,
  autoFocus,
}: PlaceAutocompleteProps) {
  // Only text the traveler typed here is looked up, never a value that was filled in for them.
  const [typed, setTyped] = useState(false);
  const { suggestions, isFetching, error, endSession } = useAutocomplete(value, {
    kind,
    ...(near ? { near } : {}),
    enabled: typed,
  });
  const { attributions } = useCapabilities();

  return (
    <Field
      label={label}
      hint={error ? 'Suggestions are unavailable. Your text is used as typed.' : undefined}
    >
      <Combobox
        inputValue={value}
        onInputChange={(text) => {
          setTyped(true);
          onSelect({ name: text });
        }}
        options={typed ? suggestions : []}
        getOptionKey={(option) => `${option.provider}:${option.placeId}`}
        getOptionLabel={(option) => option.primaryText}
        onSelect={(option) => {
          setTyped(false);
          endSession();
          onSelect({
            name: option.primaryText,
            placeId: option.placeId,
            ref: { provider: option.provider, id: option.placeId },
            ...(option.location ? { location: option.location } : {}),
            ...(option.countryCode ? { countryCode: option.countryCode } : {}),
          });
        }}
        renderOption={(option) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{option.primaryText}</span>
            {option.secondaryText ? (
              <span className="truncate text-xs text-muted-foreground">{option.secondaryText}</span>
            ) : null}
          </span>
        )}
        loading={typed && isFetching}
        emptyText={typed && value.trim().length >= 2 ? 'No matches. Your text is used as typed.' : undefined}
        footer={attributions.join(' · ') || undefined}
        listLabel={`${label} suggestions`}
        placeholder={placeholder}
        autoFocus={autoFocus}
      />
    </Field>
  );
}
