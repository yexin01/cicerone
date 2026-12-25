import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import type { ExtractedPlace } from '../../../shared/schemas.ts';
import type { Recent } from './recents.ts';

/** One row of the autocomplete's list. */
export type Option =
  | { type: 'suggestion'; key: string; suggestion: AutocompleteSuggestion }
  /** A place named by a pasted link that lists several. */
  | { type: 'linked'; key: string; place: ExtractedPlace }
  | { type: 'recent'; key: string; recent: Recent }
  /** The traveler's own words, always accepted. */
  | { type: 'typed'; key: string; text: string; note: string | undefined }
  | { type: 'clear'; key: string };

/** What choosing the row puts in the box. */
export function optionLabel(option: Option): string {
  switch (option.type) {
    case 'suggestion':
      return option.suggestion.primaryText;
    case 'linked':
      return option.place.name;
    case 'recent':
      return option.recent.name;
    case 'typed':
      return option.text;
    case 'clear':
      return '';
  }
}
