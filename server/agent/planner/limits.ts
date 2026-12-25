/** Time budgets and size caps of the planner. A model or a provider can never exceed these. */

export interface Limits {
  /** What a whole plan should take; past it the optional model repair is skipped. */
  runMs: number;
  /** Each research source (guide, holidays, weather, one search...). */
  researchMs: number;
  /** The outline call; long trips get more. */
  outlineMs: number;
  outlinePerDayMs: number;
  /** One day draft, and the whole drafting stage. */
  dayMs: number;
  draftStageMs: number;
  /** One place lookup (search or details), and all lookups of a run together. */
  lookupMs: number;
  verifyStageMs: number;
  /** Legs of one day. */
  routingMs: number;
  /** The single LLM repair call, and the refine and alternatives calls. */
  repairMs: number;
  editMs: number;
  parseMs: number;
}

export const LIMITS: Limits = {
  runMs: 90_000,
  researchMs: 8_000,
  outlineMs: 60_000,
  outlinePerDayMs: 2_000,
  dayMs: 45_000,
  draftStageMs: 70_000,
  lookupMs: 8_000,
  verifyStageMs: 30_000,
  routingMs: 12_000,
  repairMs: 25_000,
  editMs: 45_000,
  parseMs: 30_000,
};

export const CAPS = {
  /** Place lookups running at once. */
  lookupConcurrency: 4,
  draftConcurrency: 3,
  /** Consecutive provider failures after which the rest of a run stops asking. */
  breakerFailures: 5,
  mustVisit: 15,
  wishlistPlaces: 20,
  /** Edits accepted from one model answer. */
  edits: 30,
  /** Activities re-checked by one verify request. */
  verifyActivities: 250,
  alternatives: 3,
  sources: 8,
  notes: 8,
} as const;
