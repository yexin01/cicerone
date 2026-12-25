/**
 * Planning entry points. The pipeline lives in the modules beside this one: research, draft,
 * verification against real places, routing and scheduling with deterministic repair, and the edit,
 * re-verification, swap and parsing paths.
 */
export { suggestAlternatives } from './alternatives.ts';
export { generateTrip } from './generate.ts';
export { parseTripText } from './parse.ts';
export { verifyTrip } from './recheck.ts';
export { refineTrip } from './refine.ts';
export type { PlanEmit } from './stages.ts';
