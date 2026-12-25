/**
 * Short links made since the page loaded, with the choices they were made with: the trip's meta
 * remembers that a link exists, not what was left out of it.
 */

import type { ShareOptions } from '../../../../shared/share.ts';

export interface MadeLink {
  token: string;
  url: string;
  options: ShareOptions;
}

const made = new Map<string, MadeLink>();
const key = (userId: string, tripId: string) => `${userId}\n${tripId}`;

export const recallLink = (userId: string, tripId: string): MadeLink | undefined =>
  made.get(key(userId, tripId));
export const rememberLink = (userId: string, tripId: string, link: MadeLink): void => {
  made.set(key(userId, tripId), link);
};
export const forgetLink = (userId: string, tripId: string): void => {
  made.delete(key(userId, tripId));
};

export const sameChoices = (a: ShareOptions, b: ShareOptions): boolean =>
  Boolean(a.includeLogistics) === Boolean(b.includeLogistics) &&
  Boolean(a.includeNotes) === Boolean(b.includeNotes) &&
  Boolean(a.includeCosts) === Boolean(b.includeCosts);
