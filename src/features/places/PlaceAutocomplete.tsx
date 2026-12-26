import { MapPin, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Combobox, Field, IconButton } from '../../components/ui/index.ts';
import { getPlaceDetails } from '../../lib/api/endpoints.ts';
import { useAutocomplete, useImportUrl } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import type { ExtractedPlace } from '../../../shared/schemas.ts';
import type { LatLng, PlaceRef } from '../../../shared/schemas.ts';
import { OptionRow, SuggestionCredit } from './AutocompleteRows.tsx';
import { optionLabel, type Option } from './autocompleteOptions.ts';
import { findMapsLink } from './mapsLink.ts';
import { clearRecents, readRecents, rememberRecent, type Recent } from './recents.ts';

export interface PlaceSelection {
  name: string;
  /** From open data only: Google's may not be kept. */
  address?: string;
  placeId?: string;
  location?: LatLng;
  countryCode?: string;
  ref?: PlaceRef;
  /**
   * The position of the chosen place is still being looked up. The same selection is reported again,
   * with `location` when it could be found, and without this flag.
   */
  resolving?: boolean;
}

export interface PlaceAutocompleteProps {
  /** `destination` = cities, regions and countries; `place` = anything, biased towards `near`. */
  kind: 'destination' | 'place';
  /**
   * The picked name is saved as it is (a stay). Destinations always are. Such names are asked of a
   * source that lets them be kept.
   */
  keepsName?: boolean;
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
  /** Only a real place will do: the traveler's own words are not offered as an answer. */
  matchOnly?: boolean;
  /** Look up the value shown at once, as if the traveler had just typed it. */
  searchImmediately?: boolean;
}

/** Shorter text is not looked up, and needs no row of its own to be used. */
const MIN_LENGTH = 2;

export function PlaceAutocomplete({
  kind,
  keepsName = false,
  value,
  onSelect,
  near,
  label,
  placeholder,
  autoFocus,
  matchOnly = false,
  searchImmediately = false,
}: PlaceAutocompleteProps) {
  // Only text the traveler typed here is looked up, never a value that was filled in for them.
  const [typed, setTyped] = useState(searchImmediately);
  const [recents, setRecents] = useState<Recent[]>([]);
  /** Said under the box after a pasted link was followed. */
  const [linkNote, setLinkNote] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const resolver = useRef<AbortController | null>(null);
  const latest = useRef({ value, onSelect, near });
  useLayoutEffect(() => {
    latest.current = { value, onSelect, near };
  });
  useEffect(() => () => resolver.current?.abort(), []);
  useEffect(() => {
    if (!searchImmediately) return;
    // a click is what opens the list
    inputRef.current?.focus();
    inputRef.current?.click();
  }, [searchImmediately]);

  const online = useOnlineStatus();
  const link = typed ? findMapsLink(value) : null;
  const { suggestions, provider, isFetching, error, sessionToken, endSession } = useAutocomplete(value, {
    kind,
    ...(near ? { near } : {}),
    minLength: MIN_LENGTH,
    enabled: typed && !link && online,
    keepName: keepsName,
  });
  const { attributions } = useCapabilities();
  // After the box was emptied, what was found for the old text must not show under the new one.
  const [emptied, setEmptied] = useState(false);
  if (emptied && value.trim().length >= MIN_LENGTH && !isFetching) setEmptied(false);
  const current = emptied && isFetching ? [] : suggestions;

  const {
    mutate: importLink,
    cancel: cancelImport,
    isPending: reading,
    error: linkError,
    data: imported,
  } = useImportUrl({ handlesErrors: true });
  const linkedPlaces = link ? (imported?.item.places ?? []) : [];

  const loadRecents = () => {
    const list = readRecents(kind, kind === 'place' ? near : undefined);
    setRecents(matchOnly ? list.filter((item) => item.ref || item.search) : list);
  };

  /** Reports a picked place, then looks up its position when the pick did not carry one. */
  const report = (selection: PlaceSelection, session?: string) => {
    resolver.current?.abort();
    const { ref, location } = selection;
    if (!ref || location) {
      latest.current.onSelect(selection);
      return;
    }
    latest.current.onSelect({ ...selection, resolving: true });
    const controller = new AbortController();
    resolver.current = controller;
    void getPlaceDetails(
      { id: ref.id, provider: ref.provider, name: selection.name, ...(session ? { session } : {}) },
      { signal: controller.signal },
    )
      .then(
        ({ place }) => place.location,
        () => undefined,
      )
      .then((found) => {
        // The traveler has moved on: whatever they typed or picked since wins.
        if (controller.signal.aborted || latest.current.value !== selection.name) return;
        latest.current.onSelect({ ...selection, ...(found ? { location: found } : {}) });
      });
  };

  const pickLinked = (place: ExtractedPlace) => {
    const match = place.place;
    const location = match?.location ?? place.location;
    setTyped(false);
    const ref = match ? { provider: match.provider, id: match.id } : undefined;
    // The name comes from the link itself, so it is ours to keep; a Google position is not.
    rememberRecent(kind, {
      name: place.name,
      ...(ref ? { ref } : {}),
      ...(location && ref?.provider !== 'google' ? { location } : {}),
    });
    report({
      name: place.name,
      ...(match?.address && match.provider !== 'google' ? { address: match.address } : {}),
      ...(ref ? { ref, placeId: ref.id } : {}),
      ...(location ? { location } : {}),
    });
  };

  const followLink = (url: string) => {
    const bias = latest.current.near;
    importLink(
      { url, ...(bias ? { near: bias } : {}) },
      {
        onSuccess: ({ item, notices }) => {
          if (findMapsLink(latest.current.value) !== url) return;
          const places = item.places ?? [];
          const [only] = places;
          if (places.length === 1 && only) {
            setLinkNote(['Picked from your Google Maps link.', ...notices].join(' '));
            pickLinked(only);
          } else if (places.length > 1 && document.activeElement === inputRef.current) {
            // opens the list, so the places in the link can be chosen
            requestAnimationFrame(() => inputRef.current?.click());
          }
        },
      },
    );
  };
  const follow = useRef(followLink);
  useLayoutEffect(() => {
    follow.current = followLink;
  });
  useEffect(() => {
    if (!link) return;
    // a moment's grace, so a link typed or edited by hand is not fetched letter by letter
    const timer = setTimeout(() => follow.current(link), 200);
    return () => {
      clearTimeout(timer);
      cancelImport();
    };
  }, [link, cancelImport]);

  const change = (text: string) => {
    if (!text.trim()) setEmptied(true);
    setTyped(true);
    setLinkNote(undefined);
    resolver.current?.abort();
    onSelect({ name: text });
  };

  const pick = (option: Option) => {
    switch (option.type) {
      case 'suggestion': {
        const { provider: source, placeId, primaryText, secondaryText } = option.suggestion;
        const { location, countryCode } = option.suggestion;
        const ref = { provider: source, id: placeId };
        // Google's names and positions are not stored: keep the words the traveler typed instead.
        const words = value.trim();
        if (source !== 'google') {
          rememberRecent(kind, {
            name: primaryText,
            ref,
            ...(secondaryText ? { detail: secondaryText } : {}),
            ...(location ? { location } : {}),
            ...(countryCode ? { countryCode } : {}),
          });
        } else if (words) {
          rememberRecent(kind, { name: words, search: true });
        }
        setTyped(false);
        // One session token per pick: the details call ends this one.
        endSession();
        report(
          {
            name: primaryText,
            ...(secondaryText && source !== 'google' ? { address: secondaryText } : {}),
            placeId,
            ref,
            ...(location ? { location } : {}),
            ...(countryCode ? { countryCode } : {}),
          },
          sessionToken,
        );
        break;
      }
      case 'linked':
        setLinkNote('Picked from your Google Maps link.');
        pickLinked(option.place);
        break;
      case 'recent': {
        const { name, detail, ref, location, countryCode, search } = option.recent;
        if (search) {
          // back in the box as typed text, with its suggestions showing
          setTyped(true);
          requestAnimationFrame(() => inputRef.current?.click());
          break;
        }
        setTyped(false);
        rememberRecent(kind, option.recent);
        report({
          name,
          ...(detail ? { address: detail } : {}),
          ...(ref ? { ref, placeId: ref.id } : {}),
          ...(location ? { location } : {}),
          ...(countryCode ? { countryCode } : {}),
        });
        break;
      }
      case 'typed':
        setTyped(false);
        endSession();
        rememberRecent(kind, { name: option.text });
        report({ name: option.text });
        break;
      case 'clear':
        clearRecents(kind);
        setRecents([]);
        break;
    }
  };

  const instead = matchOnly ? '' : ' Your text is used as typed.';
  const problem = !online
    ? `You are offline.${instead}`
    : error
      ? `Suggestions are unavailable.${instead}`
      : undefined;
  const loading = reading || (typed && isFetching);

  let options: Option[] = [];
  let footer: ReactNode = undefined;
  if (link) {
    if (linkedPlaces.length > 1) {
      options = linkedPlaces.map((place, index) => ({ type: 'linked', key: `linked:${index}`, place }));
      const source = linkedPlaces.find((p) => p.place)?.place?.provider;
      footer = source ? <SuggestionCredit provider={source} attributions={attributions} /> : undefined;
    }
  } else if (value.trim() === '') {
    if (recents.length > 0) {
      options = [
        ...recents.map((recent, index): Option => ({ type: 'recent', key: `recent:${index}`, recent })),
        { type: 'clear', key: 'clear' },
      ];
      footer = 'Recent searches, saved on this device';
    }
  } else if (typed) {
    options = current.map((suggestion) => ({
      type: 'suggestion',
      key: `${suggestion.provider}:${suggestion.placeId}`,
      suggestion,
    }));
    if (provider && current.length > 0) {
      footer = <SuggestionCredit provider={provider} attributions={attributions} />;
    }
    // Added once the answer is in, so it is never mistaken for the only suggestion.
    if (!matchOnly && !loading && value.trim().length >= MIN_LENGTH) {
      const note = problem ?? (current.length === 0 ? 'No matches found' : undefined);
      options.push({ type: 'typed', key: 'typed', text: value, note });
    }
  }

  const listed = linkedPlaces.length;
  const hint = link
    ? reading
      ? 'Reading your Google Maps link…'
      : listed > 1
        ? `This link lists ${listed} places. Choose one.`
        : undefined
    : (linkNote ?? (typed ? problem : undefined));
  const failure =
    link && linkError
      ? `Could not read that link. ${linkError.message} Type the place name instead.`
      : link && imported && listed === 0
        ? 'No place was found in that link. Type the place name instead.'
        : undefined;

  return (
    <Field label={label} hint={hint} error={failure}>
      <Combobox
        ref={inputRef}
        inputValue={value}
        onInputChange={change}
        options={options}
        getOptionKey={(option) => option.key}
        getOptionLabel={optionLabel}
        onSelect={pick}
        renderOption={(option) => <OptionRow option={option} />}
        loading={loading}
        loadingText={link ? 'Reading your Google Maps link' : 'Searching'}
        emptyText={
          matchOnly && typed && !link && value.trim().length >= MIN_LENGTH
            ? (problem ?? 'No places found. Try other words.')
            : undefined
        }
        footer={footer}
        listLabel={`${label} suggestions`}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onFocus={loadRecents}
        leading={<MapPin aria-hidden="true" />}
        trailing={
          value ? (
            <IconButton
              label="Clear text"
              size="sm"
              tooltip={false}
              // the input keeps focus, and with it the on-screen keyboard
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                change('');
                loadRecents();
                inputRef.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </IconButton>
          ) : undefined
        }
      />
    </Field>
  );
}
