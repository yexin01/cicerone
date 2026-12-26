/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Itinerary operations: a small, serializable edit language.
 *
 * Every change to a trip that does not come from a full (re)generation is expressed as a list of
 * operations. The chat agent proposes them, the UI produces them for manual edits, and one pure
 * reducer (`applyOps` in `shared/engine`) applies them. That gives us undo/redo, previews
 * ("Cicerone wants to make 3 changes") and safe validation of anything an LLM proposes.
 */

import { z } from 'zod';
import {
  ActivityLinkSchema,
  ActivityTypeSchema,
  LatLngSchema,
  MAX_TRIP_DAYS,
  PlaceRefSchema,
  PriceDetailSchema,
  TimeSchema,
  TravelPreferencesSchema,
  TripLogisticsSchema,
} from './schemas.ts';

/** Fields a caller may provide for a brand-new activity. Server/engine fills in the rest. */
export const NewActivitySchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  location: z.string().max(300).optional(),
  type: ActivityTypeSchema,
  /** Desired start time. Omit to let the scheduler place it. */
  time: TimeSchema.optional(),
  /** Whether the hour was the traveler's own wish and later edits have to respect it. */
  timeChosen: z.boolean().optional(),
  durationMinutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60),
  estimatedCost: z.number().nonnegative().optional(),
  priceDetail: PriceDetailSchema.optional(),
  coordinates: LatLngSchema.optional(),
  place: PlaceRefSchema.optional(),
  /** Whether `place` is surely the one meant: `verified` when left out. Means nothing without a place. */
  verification: z.enum(['verified', 'ambiguous']).optional(),
  googleMapsUrl: z.string().optional(),
  imageUrl: z.string().optional(),
  tags: z.array(z.string()).optional(),
  why: z.string().max(400).optional(),
  tips: z.array(z.string()).optional(),
  links: z.array(ActivityLinkSchema).optional(),
  isLocked: z.boolean().optional(),
  isMandatory: z.boolean().optional(),
  userNotes: z.string().optional(),
});
export type NewActivity = z.infer<typeof NewActivitySchema>;

/** Fields of an existing activity that an operation may change. */
export const ActivityPatchSchema = NewActivitySchema.partial().extend({
  /** `null` takes a recorded amount away again. */
  actualCost: z.number().nonnegative().nullable().optional(),
  feedback: z.enum(['neutral', 'like', 'dislike']).optional(),
  /** Selects one of the existing transport options of the activity's leg. */
  selectedTransportOptionId: z.string().optional(),
});
export type ActivityPatch = z.infer<typeof ActivityPatchSchema>;

export const ItineraryOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_activity'),
    dayNumber: z.number().int().min(1),
    /**
     * Insert after this activity. Without this and `index` it goes where its `time` puts it, and without a
     * time to the end of the day, but ahead of dinner and of what happens after midnight.
     */
    afterActivityId: z.string().optional(),
    /** Zero-based position in the day. Ignored when `afterActivityId` is set. */
    index: z.number().int().min(0).optional(),
    /** Id for the new activity. Generated when omitted. */
    activityId: z.string().optional(),
    activity: NewActivitySchema,
  }),
  z.object({
    op: z.literal('remove_activity'),
    activityId: z.string(),
  }),
  z.object({
    op: z.literal('update_activity'),
    activityId: z.string(),
    patch: ActivityPatchSchema,
  }),
  z.object({
    op: z.literal('replace_activity'),
    activityId: z.string(),
    activity: NewActivitySchema,
  }),
  z.object({
    op: z.literal('move_activity'),
    activityId: z.string(),
    toDayNumber: z.number().int().min(1),
    /** Zero-based position in the target day. Omit it to move the stop to where it fits another day best. */
    toIndex: z.number().int().min(0).optional(),
  }),
  z.object({
    op: z.literal('reorder_day'),
    dayNumber: z.number().int().min(1),
    /** Complete new order of the day's activity ids. */
    activityIds: z.array(z.string()),
  }),
  z.object({
    op: z.literal('update_trip'),
    patch: z.object({
      title: z.string().optional(),
      summary: z.string().optional(),
      totalBudget: z.number().nonnegative().optional(),
      currency: z.string().optional(),
      travelers: z.number().int().positive().optional(),
      interests: z.array(z.string()).optional(),
      startDate: z.string().optional(),
      /** A shorter trip loses its last days with everything in them; a longer one ends with empty days. */
      durationDays: z.number().int().min(1).max(MAX_TRIP_DAYS).optional(),
      notes: z.string().optional(),
      preferences: TravelPreferencesSchema.optional(),
      logistics: TripLogisticsSchema.optional(),
    }),
  }),
  z.object({
    op: z.literal('update_day'),
    dayNumber: z.number().int().min(1),
    patch: z.object({ title: z.string().optional(), summary: z.string().optional() }),
  }),
]);
export type ItineraryOp = z.infer<typeof ItineraryOpSchema>;

/** A set of operations proposed together (by the chat agent or a suggestion chip). */
export const ProposedChangeSchema = z.object({
  id: z.string(),
  /** One-line human summary: "Swap the Uffizi to Tuesday morning and add a gelato stop". */
  summary: z.string(),
  ops: z.array(ItineraryOpSchema).min(1).max(40),
  /** Why the agent suggests this. */
  rationale: z.string().optional(),
});
export type ProposedChange = z.infer<typeof ProposedChangeSchema>;
