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

export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? tag;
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

const COMMON_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'CNY', 'INR', 'BRL'];

function currencyLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'currency' }).of(code);
    return name && name !== code ? `${code} · ${name}` : code;
  } catch {
    return code;
  }
}

/** The usual ones first, then every code the browser knows. */
export function currencyOptions(stored: string | undefined) {
  const all =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : COMMON_CURRENCIES;
  const rest = all.filter((code) => !COMMON_CURRENCIES.includes(code));
  const extra = stored && !all.includes(stored) && !COMMON_CURRENCIES.includes(stored) ? [stored] : [];
  const toOption = (value: string) => ({ value, label: currencyLabel(value) });
  return { common: [...extra, ...COMMON_CURRENCIES].map(toOption), rest: rest.map(toOption) };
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
