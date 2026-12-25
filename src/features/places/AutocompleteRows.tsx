import { Clock, Link2, MapPin, PenLine, Search, Trash2 } from 'lucide-react';
import type { PlaceProviderId } from '../../../shared/schemas.ts';
import type { Option } from './autocompleteOptions.ts';

function lines(option: Option): [string, string | undefined] {
  switch (option.type) {
    case 'suggestion':
      return [option.suggestion.primaryText, option.suggestion.secondaryText];
    case 'linked':
      return [option.place.name, option.place.city ?? option.place.place?.address];
    case 'recent':
      return [option.recent.name, option.recent.search ? 'Search again' : option.recent.detail];
    case 'typed':
      return [`Use “${option.text.trim()}” as typed`, option.note];
    case 'clear':
      return ['Clear recent searches', undefined];
  }
}

const ICONS = { suggestion: MapPin, linked: Link2, typed: PenLine, clear: Trash2 };

export function OptionRow({ option }: { option: Option }) {
  const Icon = option.type === 'recent' ? (option.recent.search ? Search : Clock) : ICONS[option.type];
  const [first, second] = lines(option);
  return (
    <>
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col">
        <span className={option.type === 'clear' ? 'truncate text-muted-foreground' : 'truncate font-medium'}>
          {first}
        </span>
        {second ? <span className="truncate text-xs text-muted-foreground">{second}</span> : null}
      </span>
    </>
  );
}

/** The credit suggestions from a provider must be shown with. */
export function SuggestionCredit({
  provider,
  attributions,
}: {
  provider: PlaceProviderId;
  attributions: readonly string[];
}) {
  // Google's name is not translated.
  if (provider === 'google') return <span translate="no">Google Maps</span>;
  if (provider === 'mock') return <span>Demo data</span>;
  const open = attributions.filter((line) => /GeoNames|OpenStreetMap/.test(line));
  return <span>{open.join(' · ') || '© OpenStreetMap contributors'}</span>;
}
