/**
 * How two copies of the traveler profile become one. The rule that matters most: what the traveler
 * deleted stays deleted. So this is a three-way merge against what both sides last agreed on (kept
 * as fingerprints): a side that changed a field wins it, a memory or taste missing on one side was
 * removed there, and "delete everything" (`wipedAt`) removes all that was known before it, also on a
 * device that was offline. Only when both changed the same field does the newer profile win. Two
 * copies that have never met are joined.
 */

import { migrateProfile } from '../../../../shared/migrate.ts';
import { PROFILE_VERSION, TravelerProfileSchema, createDefaultProfile } from '../../../../shared/profile.ts';
import type { MemoryItem, TravelerProfile } from '../../../../shared/profile.ts';
import { TravelPreferencesSchema } from '../../../../shared/schemas.ts';
import type { TravelPreferences } from '../../../../shared/schemas.ts';
import { isRecord } from '../../../lib/stores/persistence.ts';
import { canonical, isAfter } from './content.ts';
import type { ProfileBase } from './state.ts';

const MAX_MEMORIES = 200;

/** A short stable fingerprint (cyrb53): enough to notice a change. */
function hashOf(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const content = (profile: TravelerProfile) => canonical({ ...profile, updatedAt: undefined });

export const profileHash = (profile: TravelerProfile) => hashOf(content(profile));

/** Whether it holds anything about the traveler. That setup was seen or data deleted is not. */
export function hasSubstance(profile: TravelerProfile): boolean {
  const about = (p: TravelerProfile) => content({ ...p, onboardingCompleted: false, wipedAt: undefined });
  return about(profile) !== about(createDefaultProfile());
}

/** `null` when the stored value holds nothing of a profile, or is from a newer version of the app. */
export function readRemoteProfile(data: unknown): TravelerProfile | null {
  if (isRecord(data) && typeof data.version === 'number' && data.version > PROFILE_VERSION) return null;
  const strict = TravelerProfileSchema.safeParse(data);
  if (strict.success) return strict.data;
  const migrated = migrateProfile(data);
  return hasSubstance(migrated) ? migrated : null;
}

/* Fields that are one value each ------------------------------------------------------------ */

const FIELDS = [
  'displayName',
  'homeCity',
  'homeAirport',
  'homeCurrency',
  'units',
  'interests',
  'onboardingCompleted',
  'wipedAt',
] as const;
const PREFERENCES = Object.keys(TravelPreferencesSchema.shape) as (keyof TravelPreferences)[];

function fingerprints(profile: TravelerProfile): Record<string, string> {
  const print = (value: unknown) => hashOf(canonical(value ?? null));
  return Object.fromEntries([
    ...FIELDS.map((key) => [key, print(profile[key])]),
    ...PREFERENCES.map((key) => [`preferences.${key}`, print(profile.preferences[key])]),
  ]) as Record<string, string>;
}

/** What to remember about a profile both sides now agree on. */
export function profileBase(profile: TravelerProfile, version: string): ProfileBase {
  return {
    version,
    hash: profileHash(profile),
    fields: fingerprints(profile),
    memories: profile.memories.map((m) => m.id),
    tastes: Object.keys(profile.affinities).map(hashOf),
    ...(profile.wipedAt ? { wipedAt: profile.wipedAt } : {}),
  };
}

/* Merging ----------------------------------------------------------------------------------- */

/** `first` and what only `second` has, told apart by id and by wording. */
function joinMemories(first: MemoryItem[], second: MemoryItem[]): MemoryItem[] {
  const key = (memory: MemoryItem) => memory.text.trim().toLowerCase();
  const ids = new Set(first.map((m) => m.id));
  const texts = new Set(first.map(key));
  const extra = second.filter((m) => !ids.has(m.id) && !texts.has(key(m)));
  return [...first, ...extra].slice(0, MAX_MEMORIES);
}

/** "Delete everything" happened on `wiped`, and `other` has not heard of it. */
function afterWipe(
  wiped: TravelerProfile,
  other: TravelerProfile,
  base: ProfileBase | undefined,
): TravelerProfile {
  const known = new Set(base?.memories);
  const there = new Set(other.memories.map((m) => m.id));
  const since = other.memories.filter((m) => !known.has(m.id) && isAfter(m.createdAt, wiped.wipedAt!));
  // added after the wipe, taken over by it, and deleted since on the side that has not heard of it
  const kept = wiped.memories.filter((m) => !known.has(m.id) || there.has(m.id));
  return { ...wiped, memories: joinMemories(kept, since) };
}

const unheard = (side: TravelerProfile, other: TravelerProfile, base: ProfileBase | undefined) =>
  side.wipedAt !== undefined && side.wipedAt !== base?.wipedAt && isAfter(side.wipedAt, other.wipedAt ?? '');

const UNSET: ReadonlySet<unknown> = new Set([undefined, false, 'metric']);
const isSet = (value: unknown) => (Array.isArray(value) ? value.length > 0 : !UNSET.has(value));

/** Two profiles that have never met: the newer one, with what only the older one says. */
function join(newer: TravelerProfile, older: TravelerProfile, wipedAt: string | undefined): TravelerProfile {
  const merged: Record<string, unknown> = { ...newer };
  for (const field of FIELDS) merged[field] = isSet(newer[field]) ? newer[field] : older[field];
  merged.preferences = Object.fromEntries(
    PREFERENCES.map((key) => [
      key,
      isSet(newer.preferences[key]) ? newer.preferences[key] : older.preferences[key],
    ]),
  );
  merged.memories = joinMemories(newer.memories, older.memories);
  merged.affinities = { ...older.affinities, ...newer.affinities };
  // A deletion made in this browser before it knew the account says nothing about the account.
  merged.wipedAt = wipedAt;
  return parsed(merged);
}

/** Parsing drops the fields that ended up unset. */
const parsed = (merged: Record<string, unknown>) =>
  TravelerProfileSchema.parse(JSON.parse(JSON.stringify(merged)));

/** Whether any of it was there before `time`. */
const predates = (profile: TravelerProfile, time: string) =>
  !isAfter(profile.updatedAt ?? '', time) || profile.memories.some((m) => !isAfter(m.createdAt, time));

/**
 * The profile both sides should hold. Without a `base` the two have never met: what either says is
 * kept, unless the account was wiped after the data in this browser was made.
 */
export function mergeProfiles(
  base: ProfileBase | undefined,
  local: TravelerProfile,
  cloud: TravelerProfile,
): TravelerProfile {
  const localNewer = !isAfter(cloud.updatedAt ?? '', local.updatedAt ?? '');
  const [newer, older] = localNewer ? [local, cloud] : [cloud, local];

  if (!base) {
    if (unheard(cloud, local, base) && predates(local, cloud.wipedAt!)) return afterWipe(cloud, local, base);
    return join(newer, older, cloud.wipedAt);
  }
  if (unheard(cloud, local, base)) return afterWipe(cloud, local, base);
  if (unheard(local, cloud, base)) return afterWipe(local, cloud, base);

  const here = fingerprints(local);
  const there = fingerprints(cloud);
  const winner = (field: string): TravelerProfile => {
    const changedHere = here[field] !== base.fields[field];
    const changedThere = there[field] !== base.fields[field];
    if (changedHere === changedThere) return newer;
    return changedHere ? local : cloud;
  };

  const sides = [local, cloud].map((p) => ({
    memories: new Set(p.memories.map((m) => m.id)),
    tastes: new Set(Object.keys(p.affinities).map(hashOf)),
  }));
  const removedMemory = (id: string) =>
    base.memories.includes(id) && sides.some((side) => !side.memories.has(id));
  const removedTaste = (name: string) =>
    base.tastes.includes(hashOf(name)) && sides.some((side) => !side.tastes.has(hashOf(name)));
  const kept = (memories: MemoryItem[]) => memories.filter((m) => !removedMemory(m.id));

  const merged: Record<string, unknown> = { ...newer };
  for (const field of FIELDS) merged[field] = winner(field)[field];
  merged.preferences = Object.fromEntries(
    PREFERENCES.map((key) => [key, winner(`preferences.${key}`).preferences[key]]),
  );
  merged.memories = joinMemories(kept(newer.memories), kept(older.memories));
  merged.affinities = Object.fromEntries(
    Object.entries({ ...older.affinities, ...newer.affinities }).filter(([name]) => !removedTaste(name)),
  );
  return parsed(merged);
}
