/** Small helpers shared by the brief and the inspiration pipelines. */
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { GeocodeResult } from '../../types.ts';

/** Links we may keep in our own output: web pages that are not Google's (Maps content must not be stored). */
export function isCitable(url: unknown): url is string {
  if (typeof url !== 'string' || !isSafeHttpUrl(url)) return false;
  const host = new URL(url).hostname;
  return !/(^|\.)(google\.[a-z]{2,3}(\.[a-z]{2})?|goo\.gl|g\.co|g\.page|googleusercontent\.com)$/i.test(host);
}

/** BCP 47 tag of the language to write in: the request, else the profile, else English. */
export function outputLanguage(requested: string | undefined, profile: TravelerProfile | undefined): string {
  const tag = (requested || profile?.preferences.language || 'en').trim();
  // no real tag is longer (RFC 5646), and this one is written into the model's instructions
  return tag.length <= 35 && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(tag) ? tag : 'en';
}

export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** Lower case, no diacritics, single spaces: for matching place and event names. */
export function matchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** "Rome, Italy" -> "Rome"; "Rome, Florence and Venice" -> "Rome". */
export function firstPlace(destination: string): string {
  return destination.split(/[,;/|&]|\s+and\s+/i)[0]?.trim() || destination.trim();
}

/** What follows a comma: "Paris, Texas" -> ["texas"]. Empty for a bare name or an "and" list. */
export function qualifiersOf(destination: string): string[] {
  const full = destination.trim();
  const rest = full.slice(firstPlace(full).length).trim();
  return rest.startsWith(',') ? rest.split(',').map(matchKey).filter(Boolean) : [];
}

/** Results whose full name mentions more of the qualifiers first ("Paris" + Texas). Stable otherwise. */
export function byQualifiers(results: GeocodeResult[], qualifiers: string[]): GeocodeResult[] {
  const mentioned = ({ displayName }: GeocodeResult) =>
    qualifiers.filter((q) => ` ${matchKey(displayName)} `.includes(` ${q} `)).length;
  return [...results].sort((a, b) => mentioned(b) - mentioned(a));
}

/**
 * The geocoding result to believe. With a known country, a result elsewhere is a different place of
 * the same name (Valencia in Spain or in Venezuela), so it counts as not found.
 */
export function pickGeocode(results: GeocodeResult[], countryCode?: string): GeocodeResult | undefined {
  const usable = results.filter((r) => Number.isFinite(r.location.lat) && Number.isFinite(r.location.lng));
  if (!countryCode) return usable[0];
  return (
    usable.find((r) => r.countryCode?.toUpperCase() === countryCode.toUpperCase()) ??
    usable.find((r) => !r.countryCode)
  );
}
