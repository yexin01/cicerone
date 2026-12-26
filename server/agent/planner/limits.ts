/** Time budgets and size caps of the planner. A model or a provider can never exceed these. */

export interface Limits {
  /**
   * A whole plan or change, from the first lookup to the result. The host ends a request after five
   * minutes, and a plan that is not out by then is lost with everything it cost.
   */
  runMs: number;
  /** The same for a re-check and for swaps, which the traveler's browser does not wait for as long. */
  recheckMs: number;
  alternativesMs: number;
  /** What checking, routing and finishing need: with no more than this left, nothing is drafted. */
  afterDraftMs: number;
  /** What routing and finishing need: with no more than this left, nothing is looked up. */
  afterVerifyMs: number;
  /** What the last stage needs. */
  finishMs: number;
  /** With less time than this a model is not asked at all. */
  leastModelMs: number;
  /** How often a slow model call says that it is still going. */
  progressEveryMs: number;
  /** Each research source (guide, holidays, weather, one search...). */
  researchMs: number;
  /** The outline call. */
  outlineMs: number;
  /** One day draft, and the whole drafting stage. */
  dayMs: number;
  draftStageMs: number;
  /**
   * One place search, and one fetch of details. Both include the wait for a turn: the free services
   * take one request a second from the whole server, whoever else is planning, and let forty wait. A
   * service that does not answer is given up much sooner, by its own provider.
   */
  lookupMs: number;
  detailsMs: number;
  /** The time spent finding destinations and towns on the map over a whole run. */
  geocodeStageMs: number;
  /** Looking up the must-sees, before anything is drafted. */
  wishesMs: number;
  /**
   * The time spent searching, and separately fetching details, over a whole run. A week takes half a
   * minute, and three planned at once take turns. A long trip earns more, up to twice this.
   */
  verifyStageMs: number;
  /** Legs of one day, and all routing of a run. The rest of the legs are estimated. */
  routingMs: number;
  routeStageMs: number;
  /** The single LLM repair call, and the refine and alternatives calls. */
  repairMs: number;
  editMs: number;
  parseMs: number;
}

/*
 * A model turn may take two minutes with a real provider, and up to three when its answer is still coming
 * in by then. The calls a result depends on (outline, refine) get more than two; the ones with a fallback
 * (day details, repair) get tight deadlines, with just enough time to turn from a silent model to others.
 * Together the stages could take far longer than a run may, so each of them also leaves the later
 * ones enough to finish with.
 */
export const LIMITS: Limits = {
  runMs: 270_000,
  recheckMs: 75_000,
  alternativesMs: 110_000,
  afterDraftMs: 75_000,
  afterVerifyMs: 25_000,
  finishMs: 10_000,
  leastModelMs: 8_000,
  progressEveryMs: 15_000,
  researchMs: 8_000,
  outlineMs: 170_000,
  dayMs: 45_000,
  draftStageMs: 60_000,
  lookupMs: 45_000,
  detailsMs: 45_000,
  geocodeStageMs: 30_000,
  wishesMs: 30_000,
  verifyStageMs: 90_000,
  routingMs: 12_000,
  routeStageMs: 75_000,
  repairMs: 35_000,
  editMs: 130_000,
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
  /** Must-sees and imported places planned with; a long trip gets as many as it has room for. */
  mustVisit: 15,
  wishlistPlaces: 20,
  placesOfLongTrip: 60,
  /** Imported places read, for the repeats among them and to say how many were not used. */
  importsRead: 200,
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
