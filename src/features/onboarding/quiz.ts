/**
 * The taste calibration: eight this-or-that choices, and the deterministic step from answers to
 * profile fields. Only what was picked counts: not choosing something is never read as disliking it.
 */

import {
  Building2,
  Coffee,
  Compass,
  Landmark,
  MapPin,
  MoonStar,
  Mountain,
  Palette,
  ShoppingBag,
  Star,
  Store,
  Sunrise,
  Trees,
  Users,
  UtensilsCrossed,
  Waves,
  type LucideIcon,
} from 'lucide-react';
import type { InterestId, TravelerProfile } from '../../../shared/profile.ts';
import type { BudgetStyle, Mobility, Pace, TravelPreferences } from '../../../shared/schemas.ts';

export interface Choice {
  label: string;
  detail: string;
  icon: LucideIcon;
  interests: InterestId[];
  /** Affinity keys, in the form `updateAffinities` stores them. */
  tags: string[];
}

export interface Pair {
  id: string;
  question: string;
  choices: readonly [Choice, Choice];
}

export const PAIRS: readonly Pair[] = [
  {
    id: 'eating',
    question: 'A free evening to eat',
    choices: [
      {
        label: 'Street food and markets',
        detail: 'Stalls, counters, whatever smells good',
        icon: Store,
        interests: ['food', 'local_life'],
        tags: ['street-food', 'market'],
      },
      {
        label: 'A table worth booking',
        detail: 'One long dinner, planned ahead',
        icon: UtensilsCrossed,
        interests: ['food'],
        tags: ['fine-dining'],
      },
    ],
  },
  {
    id: 'culture',
    question: 'A morning indoors',
    choices: [
      {
        label: 'Old stones and stories',
        detail: 'Ruins, palaces and how people lived',
        icon: Landmark,
        interests: ['history'],
        tags: ['history', 'ruins'],
      },
      {
        label: 'Galleries and design',
        detail: 'Paintings, objects, new ideas',
        icon: Palette,
        interests: ['art'],
        tags: ['art', 'museum'],
      },
    ],
  },
  {
    id: 'energy',
    question: 'The best way to start a day',
    choices: [
      {
        label: 'A hike with a view',
        detail: 'Boots on, earn the lookout',
        icon: Mountain,
        interests: ['nature', 'adventure'],
        tags: ['nature', 'hiking', 'viewpoint'],
      },
      {
        label: 'A slow café morning',
        detail: 'Good coffee, nowhere to be',
        icon: Coffee,
        interests: ['coffee', 'relaxation'],
        tags: ['cafe', 'coffee'],
      },
    ],
  },
  {
    id: 'hours',
    question: 'When a city is at its best',
    choices: [
      {
        label: 'Out late',
        detail: 'Bars, gigs, the last tram home',
        icon: MoonStar,
        interests: ['nightlife', 'music'],
        tags: ['nightlife', 'live-music', 'bar'],
      },
      {
        label: 'Early light',
        detail: 'Empty squares and soft morning photos',
        icon: Sunrise,
        interests: ['photography'],
        tags: ['photography', 'viewpoint'],
      },
    ],
  },
  {
    id: 'sights',
    question: 'First day somewhere new',
    choices: [
      {
        label: 'The must-sees',
        detail: 'The famous ones are famous for a reason',
        icon: Star,
        interests: ['architecture'],
        tags: ['landmark', 'sightseeing'],
      },
      {
        label: 'Where locals go',
        detail: 'Side streets and neighbourhood places',
        icon: MapPin,
        interests: ['local_life'],
        tags: ['local', 'neighbourhood'],
      },
    ],
  },
  {
    id: 'downtime',
    question: 'A spare afternoon',
    choices: [
      {
        label: 'Browsing shops',
        detail: 'Bookshops, vintage, things to bring home',
        icon: ShoppingBag,
        interests: ['shopping'],
        tags: ['shopping'],
      },
      {
        label: 'Doing nothing by the water',
        detail: 'A beach, a riverbank, a bench',
        icon: Waves,
        interests: ['relaxation'],
        tags: ['relaxation', 'beach'],
      },
    ],
  },
  {
    id: 'scenery',
    question: 'What makes you stop and look',
    choices: [
      {
        label: 'Grand buildings',
        detail: 'Domes, towers, clever engineering',
        icon: Building2,
        interests: ['architecture'],
        tags: ['architecture'],
      },
      {
        label: 'Parks and gardens',
        detail: 'Shade, green and room to breathe',
        icon: Trees,
        interests: ['nature'],
        tags: ['park', 'garden'],
      },
    ],
  },
  {
    id: 'thrill',
    question: 'One highlight to book',
    choices: [
      {
        label: 'Something a bit daring',
        detail: 'Kayaks, climbs, a story to tell',
        icon: Compass,
        interests: ['adventure'],
        tags: ['adventure'],
      },
      {
        label: 'Easy fun for everyone',
        detail: 'Nobody gets left behind',
        icon: Users,
        interests: ['family'],
        tags: ['family'],
      },
    ],
  },
];

export interface Answers {
  /** Pair id to the chosen side. A skipped pair is absent. */
  picks: Readonly<Record<string, 0 | 1>>;
  pace?: Pace | undefined;
  budgetStyle?: BudgetStyle | undefined;
  dietary: string[];
  mobility?: Mobility | undefined;
}

/** The answers a traveler starts from: what the profile already says about needs and style. */
export function startingAnswers(profile: TravelerProfile): Answers {
  const { pace, budgetStyle, dietary, mobility } = profile.preferences;
  return { picks: {}, pace, budgetStyle, dietary: [...(dietary ?? [])], mobility };
}

/** One choice is enough to lean towards something, two pointing the same way make it firmer. */
const ONE_PICK = 0.4;
const MORE_PICKS = 0.6;

export function applyAnswers(
  profile: TravelerProfile,
  answers: Answers,
): Pick<TravelerProfile, 'interests' | 'affinities' | 'preferences'> {
  const interests = new Set(profile.interests);
  const counts = new Map<string, number>();
  for (const pair of PAIRS) {
    const side = answers.picks[pair.id];
    if (side === undefined) continue;
    const choice = pair.choices[side];
    for (const id of choice.interests) interests.add(id);
    for (const tag of choice.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }

  const affinities = { ...profile.affinities };
  for (const [tag, count] of counts) {
    const score = count > 1 ? MORE_PICKS : ONE_PICK;
    affinities[tag] = Math.max(affinities[tag] ?? score, score);
  }

  const preferences: TravelPreferences = {
    ...profile.preferences,
    // an explicit undefined clears the field in the store
    dietary: answers.dietary.length > 0 ? [...answers.dietary] : undefined,
  };
  if (answers.pace) preferences.pace = answers.pace;
  if (answers.budgetStyle) preferences.budgetStyle = answers.budgetStyle;
  if (answers.mobility) preferences.mobility = answers.mobility;

  return { interests: [...interests], affinities, preferences };
}
