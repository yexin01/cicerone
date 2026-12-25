/** Time budgets and size caps of the planner. A model or a provider can never exceed these. */

export interface Limits {
  /** What a whole plan should take; past it the optional model repair is skipped. */
  runMs: number;
  /** How often a slow model call says that it is still going. */
  progressEveryMs: number;
  /** Each research source (guide, holidays, weather, one search...). */
  researchMs: number;
  /** The outline call; long trips get more. */
  outlineMs: number;
  outlinePerDayMs: number;
  /** One day draft, and the whole drafting stage. */
  dayMs: number;
  draftStageMs: number;
  /** One place search, and one fetch of details (opening hours can queue behind a slow service). */
  lookupMs: number;
  detailsMs: number;
  /** The time spent finding destinations and towns on the map over a whole run. */
  geocodeStageMs: number;
  /**
   * The time spent searching, and separately fetching details, over a whole run. A long trip earns
   * more, up to twice this.
   */
  verifyStageMs: number;
  /** Legs of one day. */
  routingMs: number;
  /** The single LLM repair call, and the refine and alternatives calls. */
  repairMs: number;
  editMs: number;
  parseMs: number;
}

/*
 * A model turn may take two minutes with a real provider. The calls a result depends on (outline,
 * refine) get generous deadlines; the ones with a fallback (day details, repair) get tight ones.
 */
export const LIMITS: Limits = {
  runMs: 90_000,
  progressEveryMs: 15_000,
  researchMs: 8_000,
  outlineMs: 100_000,
  outlinePerDayMs: 2_000,
  dayMs: 45_000,
  draftStageMs: 60_000,
  lookupMs: 8_000,
  detailsMs: 15_000,
  geocodeStageMs: 30_000,
  verifyStageMs: 45_000,
  routingMs: 12_000,
  repairMs: 25_000,
  editMs: 90_000,
  parseMs: 30_000,
};

export const CAPS = {
  /** Place lookups running at once. */
  lookupConcurrency: 4,
  draftConcurrency: 3,
  /** Consecutive provider failures after which the rest of a run stops asking. */
  breakerFailures: 5,
  /** Place searches of one run, whatever the trip asks for. */
  lookupsPerRun: 250,
  /** Past this many lookups each further one adds a little to the time budget. */
  lookupsInBaseBudget: 30,
  extraMsPerLookup: 1_500,
  /** Destinations read from one request, and searches for areas in one run. */
  destinations: 6,
  areasPerRun: 80,
  /** Places of one trip the weather is looked up for. */
  forecasts: 6,
  mustVisit: 15,
  wishlistPlaces: 20,
  /** Edits accepted from one model answer. */
  edits: 30,
  /** Stops of one day, and of a whole trip, that a change can be worked out for. */
  dayStops: 100,
  tripStops: 600,
  /** Activities re-checked by one verify request. */
  verifyActivities: 250,
  alternatives: 3,
  sources: 8,
  notes: 8,
} as const;
