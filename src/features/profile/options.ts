/** The choices the profile page offers, beyond those shared with the setup. */

import type { Companions, TravelMode } from '../../../shared/schemas.ts';

export const TRANSPORT_OPTIONS = [
  { value: 'walk', label: 'Walking' },
  { value: 'transit', label: 'Public transport' },
  { value: 'drive', label: 'Car or taxi' },
  { value: 'bicycle', label: 'Bicycle' },
] satisfies ReadonlyArray<{ value: TravelMode; label: string }>;

export const COMPANION_OPTIONS = [
  { value: 'solo', label: 'On my own' },
  { value: 'couple', label: 'As a couple' },
  { value: 'family', label: 'With family' },
  { value: 'friends', label: 'With friends' },
  { value: 'group', label: 'In a group' },
] satisfies ReadonlyArray<{ value: Companions; label: string }>;

export const labelOf = (
  options: ReadonlyArray<{ value: string; label: string }>,
  value: string | undefined,
): string | undefined => options.find((option) => option.value === value)?.label;

/** Languages offered for plans and answers. A stored tag outside the list is kept and shown. */
const LANGUAGES = [
  'en',
  'it',
  'es',
  'fr',
  'de',
  'pt',
  'nl',
  'sv',
  'da',
  'nb',
  'fi',
  'pl',
  'cs',
  'el',
  'tr',
  'uk',
  'ru',
  'ar',
  'he',
  'hi',
  'th',
  'vi',
  'id',
  'ja',
  'ko',
  'zh',
];

// made once: the page asks for every name again with each key that is typed
let names: Intl.DisplayNames | undefined;

export function languageName(tag: string): string {
  try {
    names ??= new Intl.DisplayNames(['en'], { type: 'language' });
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export function languageOptions(stored: string | undefined) {
  const tags = stored && !LANGUAGES.includes(stored) ? [...LANGUAGES, stored] : LANGUAGES;
  return tags
    .map((value) => ({ value, label: languageName(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Half-hour steps between two times, plus the stored time when it is not one of them. */
export function timeOptions(from: string, to: string, stored: string | undefined) {
  const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const format = (minutes: number) =>
    `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const times: string[] = [];
  const end = toMinutes(to) || 24 * 60;
  for (let minutes = toMinutes(from); minutes <= end; minutes += 30) times.push(format(minutes));
  if (stored && !times.includes(stored)) times.push(stored);
  return times.map((value) => ({ value, label: value === '00:00' ? 'Midnight' : value }));
}
