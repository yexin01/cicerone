/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Traveler profile: the durable, user-owned personalization record.
 *
 * It has three layers:
 * 1. Explicit preferences the traveler set (`preferences`, identity fields).
 * 2. Memories: short natural-language facts learned from feedback, edits and chat.
 *    Always visible and deletable by the user.
 * 3. Affinities: numeric scores per tag/category derived deterministically from likes/dislikes,
 *    used to rank candidate places.
 *
 * The profile lives in the browser (localStorage) and syncs to the cloud when signed in.
 * It is sent with planning/chat requests; the server never stores it.
 */

import { z } from 'zod';
import { TravelPreferencesSchema } from './schemas.ts';

export const PROFILE_VERSION = 1 as const;

export const MemoryKindSchema = z.enum(['like', 'dislike', 'constraint', 'fact']);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

export const MemorySourceSchema = z.enum(['feedback', 'chat', 'manual', 'import', 'onboarding']);
export type MemorySource = z.infer<typeof MemorySourceSchema>;

export const MemoryItemSchema = z.object({
  id: z.string().min(1),
  /** One sentence, third person: "Prefers family-run trattorias over fine dining". */
  text: z.string().min(1).max(300),
  kind: MemoryKindSchema,
  source: MemorySourceSchema,
  /** 0..1, how sure we are this is a durable preference. */
  confidence: z.number().min(0).max(1).default(0.6),
  /** Short note on what it was learned from ("Liked 3 street-food stops in Bangkok"). */
  evidence: z.string().max(300).optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const TravelerProfileSchema = z.object({
  version: z.literal(PROFILE_VERSION).default(PROFILE_VERSION),
  displayName: z.string().max(80).optional(),
  homeCity: z.string().max(120).optional(),
  /** IATA code or airport name. */
  homeAirport: z.string().max(80).optional(),
  /** ISO 4217. Budgets and costs can be shown converted to this currency. */
  homeCurrency: z.string().max(3).optional(),
  units: z.enum(['metric', 'imperial']).default('metric'),
  /** Stable interest ids, see `INTEREST_OPTIONS`. */
  interests: z.array(z.string()).default([]),
  preferences: TravelPreferencesSchema.default({}),
  memories: z.array(MemoryItemSchema).default([]),
  /** tag or activity type -> score in [-1, 1]. */
  affinities: z.record(z.string(), z.number().min(-1).max(1)).default({}),
  onboardingCompleted: z.boolean().default(false),
  updatedAt: z.string().optional(),
  /** When the traveler last deleted everything: sync lets nothing older than this come back. */
  wipedAt: z.string().optional(),
});
export type TravelerProfile = z.infer<typeof TravelerProfileSchema>;

/** A behavioural signal the client records and periodically sends to `/api/profile/learn`. */
export const PreferenceSignalSchema = z.object({
  kind: z.enum(['like', 'dislike', 'removed', 'added', 'locked', 'replaced', 'chat', 'wishlist']),
  activity: z
    .object({
      title: z.string(),
      type: z.string(),
      tags: z.array(z.string()).optional(),
      description: z.string().optional(),
      destination: z.string().optional(),
    })
    .optional(),
  /** For `chat` signals: what the traveler said. */
  text: z.string().max(500).optional(),
  at: z.string(),
});
export type PreferenceSignal = z.infer<typeof PreferenceSignalSchema>;

/** Interests offered in the UI. `id` is stable and stored; `label` is display text. */
export const INTEREST_OPTIONS = [
  { id: 'food', label: 'Food & Dining' },
  { id: 'history', label: 'History & Culture' },
  { id: 'nature', label: 'Nature & Outdoors' },
  { id: 'art', label: 'Art & Museums' },
  { id: 'nightlife', label: 'Nightlife' },
  { id: 'shopping', label: 'Shopping' },
  { id: 'relaxation', label: 'Relaxation' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'local_life', label: 'Local Life' },
  { id: 'adventure', label: 'Adventure' },
  { id: 'photography', label: 'Photo Spots' },
  { id: 'music', label: 'Live Music' },
  { id: 'coffee', label: 'Coffee & Cafes' },
  { id: 'family', label: 'Family Fun' },
] as const;
export type InterestId = (typeof INTEREST_OPTIONS)[number]['id'];

export const DIETARY_OPTIONS = [
  { id: 'vegetarian', label: 'Vegetarian' },
  { id: 'vegan', label: 'Vegan' },
  { id: 'pescatarian', label: 'Pescatarian' },
  { id: 'halal', label: 'Halal' },
  { id: 'kosher', label: 'Kosher' },
  { id: 'gluten_free', label: 'Gluten-free' },
  { id: 'lactose_free', label: 'Lactose-free' },
  { id: 'nut_allergy', label: 'Nut allergy' },
] as const;

export const AVOID_OPTIONS = [
  { id: 'crowds', label: 'Crowds' },
  { id: 'tourist_traps', label: 'Tourist traps' },
  { id: 'long_queues', label: 'Long queues' },
  { id: 'early_mornings', label: 'Early mornings' },
  { id: 'late_nights', label: 'Late nights' },
  { id: 'long_walks', label: 'Long walks' },
  { id: 'heights', label: 'Heights' },
] as const;

/** A fresh profile with defaults applied. */
export function createDefaultProfile(): TravelerProfile {
  return TravelerProfileSchema.parse({});
}
