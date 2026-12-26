/**
 * What the model is asked to return. Kept small and shallow, with required (nullable) fields, and
 * with no room for coordinates, URLs, opening hours or travel times. Lengths and ranges are enforced
 * by code afterwards: a single oversized field must not cost the whole answer.
 */
import { z } from 'zod';

export const STOP_TYPES = ['food', 'culture', 'nature', 'leisure', 'shopping', 'nightlife'] as const;
export type StopType = (typeof STOP_TYPES)[number];
const StopTypeSchema = z.enum(STOP_TYPES);

const OutlineStopSchema = z.object({
  /** As a traveler would search for it. */
  name: z.string(),
  area: z.string().nullable(),
  type: StopTypeSchema,
  durationMinutes: z.number(),
  indoor: z.boolean(),
  mustBook: z.boolean(),
  why: z.string(),
  estimatedCost: z.number(),
});

export const OutlineSchema = z.object({
  title: z.string(),
  summary: z.string(),
  proposedBudget: z.number().nullable(),
  days: z.array(
    z.object({
      dayNumber: z.number(),
      theme: z.string(),
      city: z.string().nullable(),
      stops: z.array(OutlineStopSchema),
    }),
  ),
});
export type Outline = z.infer<typeof OutlineSchema>;

/** A full stop, as drafted for a day or suggested as a new or replacement stop. */
export const DraftStopSchema = OutlineStopSchema.extend({
  /** Name plus city, for the places search. */
  placeQuery: z.string().nullable(),
  /** What signs there call it. Open maps do not know every name that travelers use. */
  localName: z.string().nullable(),
  startTime: z.string().nullable(),
  description: z.string(),
  tags: z.array(z.string()),
  tips: z.array(z.string()),
  priceNote: z.string().nullable(),
});
export type DraftStop = z.infer<typeof DraftStopSchema>;

export const DayDraftSchema = z.object({
  title: z.string(),
  summary: z.string(),
  stops: z.array(DraftStopSchema),
});
export type DayDraft = z.infer<typeof DayDraftSchema>;

/** A flat form of `ItineraryOp`: the fields a model must never write do not exist here. */
export const EditSchema = z.object({
  action: z.enum(['add', 'remove', 'replace', 'move', 'retime']),
  activityId: z.string().nullable(),
  dayNumber: z.number().nullable(),
  startTime: z.string().nullable(),
  /** Whether the hour is the traveler's own, which later changes leave alone. */
  hourAsked: z.boolean(),
  durationMinutes: z.number().nullable(),
  stop: DraftStopSchema.nullable(),
});
export type Edit = z.infer<typeof EditSchema>;

export const EditsSchema = z.object({ edits: z.array(EditSchema), summary: z.string() });

export const AlternativesSchema = z.object({ options: z.array(DraftStopSchema) });

export const ParsedSchema = z.object({
  destination: z.string().nullable(),
  /** The words that say when, before the date that is made of them. */
  whenWords: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  monthOnly: z.boolean(),
  durationDays: z.number().nullable(),
  travelers: z.number().nullable(),
  budgetAmount: z.number().nullable(),
  currency: z.string().nullable(),
  interests: z.array(z.string()),
  pace: z.enum(['relaxed', 'balanced', 'packed']).nullable(),
  budgetStyle: z.enum(['budget', 'mid', 'premium', 'luxury']).nullable(),
  companions: z.enum(['solo', 'couple', 'family', 'friends', 'group']).nullable(),
  mobility: z.enum(['limited_walking', 'wheelchair', 'stroller']).nullable(),
  dietary: z.array(z.string()),
  avoid: z.array(z.string()),
  mustVisit: z.array(z.string()),
  notes: z.string().nullable(),
});
export type Parsed = z.infer<typeof ParsedSchema>;
