/**
 * Which article titles may stand for a destination. A bare title means the best-known place of that
 * name, so "Paris" must not be used for "Paris, Texas", nor "Cambridge" for the one in Massachusetts,
 * without checking that the article is about the same spot.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { AppDeps } from '../../types.ts';
import { firstPlace, matchKey, qualifiersOf } from './common.ts';
import { attempt } from './deadline.ts';
import { BUDGET_MS, type Destination } from './facts.ts';

/** Further apart than this, a place and the article with its name are two different places. */
const SAME_NAME_METERS = 1_000_000;
/** How close the article of a shortened name must be when the traveler said which one they mean. */
const QUALIFIED_METERS = 100_000;

const OTHER_NAMES: Record<string, string[]> = {
  US: ['usa', 'united states of america'],
  GB: ['uk', 'great britain', 'england', 'scotland', 'wales'],
};

function namesCountry(qualifier: string, code: string | undefined): boolean {
  if (!code) return false;
  const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? '';
  return [code, name, ...(OTHER_NAMES[code] ?? [])].some((known) => matchKey(known) === qualifier);
}

/** Titles to try, most exact first; empty when even the full name would be about somewhere else. */
export async function articleTitles(
  deps: AppDeps,
  destination: string,
  place: Destination,
  signal: AbortSignal,
): Promise<string[]> {
  const full = destination.trim();
  const first = firstPlace(full);
  const titles = [...new Set([full, first])];
  const { location, countryCode } = place;

  let apart: number | undefined;
  if (location) {
    const article = await attempt(deps.logger, 'summary', BUDGET_MS.summary, signal, (s) =>
      deps.knowledge.summary(first, 'en', s),
    );
    if (article?.location) apart = haversineMeters(article.location, location);
  }

  const qualifiers = qualifiersOf(full);
  if (qualifiers.length > 0) {
    const inCountry = qualifiers.every((q) => namesCountry(q, countryCode));
    const same =
      apart === undefined ? inCountry : apart < QUALIFIED_METERS || (inCountry && apart < SAME_NAME_METERS);
    return same ? titles : [full];
  }
  if (apart !== undefined && apart > SAME_NAME_METERS) return titles.filter((title) => title !== first);
  return titles;
}
