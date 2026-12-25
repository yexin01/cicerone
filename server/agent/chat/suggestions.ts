/** Follow-up prompts for when the model offers none. */
import type { ChatRequest } from '../../../shared/api.ts';
import { words } from './text.ts';

export interface TurnFlags {
  proposed: boolean;
  places: boolean;
  weather: boolean;
  web: boolean;
}

export function defaultSuggestions(req: ChatRequest, flags: Partial<TurnFlags> = {}): string[] {
  const { itinerary, context } = req;
  if (!itinerary) {
    return ['What should I not miss on a first visit?', 'Help me choose where to go', 'What should I pack?'];
  }
  const day = itinerary.days.find((d) => d.dayNumber === context?.selectedDayNumber) ?? itinerary.days[0];
  const n = day?.dayNumber ?? 1;

  const candidates = [
    flags.proposed ? 'Why did you suggest these changes?' : '',
    flags.places ? `Add one of these to day ${n}` : '',
    flags.weather ? `Give me a rainy-day option for day ${n}` : '',
    `Make day ${n} less packed`,
    itinerary.logistics.accommodation.name ? 'Find dinner near my hotel' : `Find dinner for day ${n}`,
    'What should I book ahead?',
    flags.web ? '' : 'Any strikes or events during my trip?',
    'What will the weather be like?',
  ];

  // do not offer back what was just asked
  const asked = words(req.messages.at(-1)?.text ?? '').join(' ');
  return candidates.filter((prompt) => prompt && words(prompt).join(' ') !== asked).slice(0, 3);
}
