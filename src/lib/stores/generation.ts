/**
 * Trip generation and refinement runs. They live here, not in a page, so navigating away does not
 * cancel them. One generation at a time, and one refinement per trip.
 */

import { create } from 'zustand';
import type { z } from 'zod';
import type {
  GenerateRequestSchema,
  GroundingInfo,
  PlanStage,
  RefineRequestSchema,
} from '../../../shared/api.ts';
import { PlanStageSchema } from '../../../shared/api.ts';
import type { ActivityWarning } from '../../../shared/schemas.ts';
import { generateTrip, refineTrip } from '../api/endpoints.ts';
import type { PlanProgressEvent, PlanResult } from '../api/endpoints.ts';
import { ApiError, abortedError, isAbortError, toApiError } from '../api/errors.ts';
import { getConfigSnapshot } from '../config.ts';
import { isEqual, itineraryForRequest } from '../trip/itinerary.ts';
import { getProfileForRequest } from './profile.ts';
import { READ_ONLY_MESSAGE, useTripsStore } from './trips.ts';

export type GenerateInput = z.input<typeof GenerateRequestSchema>;
export type RefineInput = Omit<z.input<typeof RefineRequestSchema>, 'itinerary'>;
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface PlanOutline {
  title?: string | undefined;
  days: Array<{ dayNumber: number; date: string; title?: string | undefined }>;
}

export interface PlanRun<R> {
  status: RunStatus;
  /** The trip being refined, or the trip a generation created. */
  tripId: string | null;
  /** What was asked for, kept for retrying. */
  request: R;
  stage: PlanStage | null;
  stages: Partial<Record<PlanStage, 'start' | 'done' | 'skipped'>>;
  /** 0..1, derived from the stages; never goes backwards. */
  progress: number;
  /** Narration of the work, oldest first. */
  messages: string[];
  outline: PlanOutline | null;
  error: ApiError | null;
  changeSummary: string | null;
  warnings: ActivityWarning[];
  grounding: GroundingInfo | null;
  /** The traveler edited the trip while it was refined; undo brings their version back. */
  replacedEdits: boolean;
  startedAt: string;
  /** `null` while it runs. */
  endedAt: string | null;
}

export interface GenerationState {
  generation: PlanRun<GenerateInput> | null;
  refinements: Record<string, PlanRun<RefineInput>>;
  /** Resolves with the new trip's id; rejects with an `ApiError` (`aborted` when cancelled). */
  startGeneration: (request: GenerateInput) => Promise<string>;
  /** Resolves with the trip id once the refined plan has replaced it, as one undo step. */
  startRefine: (tripId: string, request: RefineInput) => Promise<string>;
  /** Without an id, cancels the generation; with one, that trip's refinement. */
  cancel: (tripId?: string) => void;
  retry: (tripId?: string) => Promise<string> | null;
  /** Forgets a finished run. */
  dismiss: (tripId?: string) => void;
}

type AnyRun = PlanRun<GenerateInput> | PlanRun<RefineInput>;

const MAX_MESSAGES = 200;
const GENERATE = '';

interface Active {
  controller: AbortController;
  request: unknown;
  promise: Promise<string>;
}

/** Keyed by trip id, or `GENERATE`. */
const active = new Map<string, Active>();

/** A rejected promise that does not count as unhandled when the caller ignores it. */
function rejected(error: ApiError): Promise<never> {
  const promise = Promise.reject<never>(error);
  promise.catch(() => {});
  return promise;
}

const newRun = <R>(request: R, tripId: string | null): PlanRun<R> => ({
  status: 'running',
  tripId,
  request,
  stage: null,
  stages: {},
  progress: 0,
  messages: [],
  outline: null,
  error: null,
  changeSummary: null,
  warnings: [],
  grounding: null,
  replacedEdits: false,
  startedAt: new Date().toISOString(),
  endedAt: null,
});

const ended = <S extends RunStatus>(status: S) => ({ status, endedAt: new Date().toISOString() });

/** Roughly what part of a run each stage takes. Writing the days is most of it. */
const SHARE: Readonly<Record<PlanStage, number>> = {
  research: 0.05,
  candidates: 0.05,
  draft: 0.6,
  verify: 0.18,
  routes: 0.06,
  schedule: 0.03,
  finalize: 0.03,
};
/** Of a stage that has not said how far it is: enough to see that it has begun. */
const BEGUN = 0.1;

function progressOf(run: AnyRun, stages: AnyRun['stages'], done = BEGUN): number {
  const passed = PlanStageSchema.options.reduce(
    (sum, stage) => sum + (stages[stage] ? SHARE[stage] * (stages[stage] === 'start' ? done : 1) : 0),
    0,
  );
  return Math.max(run.progress, Math.min(0.99, passed));
}

const say = (messages: string[], message: string | undefined) =>
  message ? [...messages, message].slice(-MAX_MESSAGES) : messages;

function afterEvent(run: AnyRun, event: PlanProgressEvent): Partial<AnyRun> {
  if (event.type === 'progress') {
    return {
      messages: say(run.messages, event.message),
      progress: progressOf(run, run.stages, event.done),
    };
  }
  if (event.type === 'outline') return { outline: { title: event.title, days: event.days } };
  if (event.type !== 'stage') return {};
  const stages = { ...run.stages, [event.stage]: event.status };
  return {
    stages,
    stage: event.status === 'start' ? event.stage : run.stage,
    progress: progressOf(run, stages),
    messages: say(run.messages, event.message),
  };
}

export const useGenerationStore = create<GenerationState>()((set, get) => {
  const runOf = (key: string): AnyRun | null =>
    key === GENERATE
      ? get().generation
      : Object.hasOwn(get().refinements, key)
        ? get().refinements[key]!
        : null;

  const patch = (key: string, change: (run: AnyRun) => Partial<AnyRun>) => {
    const run = runOf(key);
    if (!run) return;
    const next = { ...run, ...change(run) } as AnyRun;
    if (key === GENERATE) set({ generation: next as PlanRun<GenerateInput> });
    else set((s) => ({ refinements: { ...s.refinements, [key]: next as PlanRun<RefineInput> } }));
  };

  const execute = (
    key: string,
    request: unknown,
    work: (
      signal: AbortSignal,
      onEvent: (event: PlanProgressEvent) => void,
    ) => Promise<{ tripId: string; result: PlanResult; replacedEdits?: boolean }>,
  ): Promise<string> => {
    const controller = new AbortController();
    const current = () => active.get(key)?.controller === controller;
    const entry: Active = { controller, request, promise: Promise.resolve('') };
    active.set(key, entry);
    entry.promise = (async () => {
      try {
        const {
          tripId,
          result,
          replacedEdits = false,
        } = await work(controller.signal, (event) => {
          if (current()) patch(key, (run) => afterEvent(run, event));
        });
        if (current()) {
          patch(key, () => ({
            ...ended('succeeded'),
            tripId,
            progress: 1,
            replacedEdits,
            changeSummary: result.changeSummary ?? null,
            warnings: result.warnings ?? [],
            grounding: result.grounding ?? null,
          }));
        }
        return tripId;
      } catch (cause) {
        const error = toApiError(cause);
        if (current()) {
          patch(key, () => (isAbortError(error) ? ended('cancelled') : { ...ended('failed'), error }));
        }
        throw error;
      } finally {
        if (current()) active.delete(key);
      }
    })();
    entry.promise.catch(() => {});
    return entry.promise;
  };

  /** The same request again (a double click) joins the run; a different one has to wait. */
  const joinRunning = (key: string, request: unknown, busy: string): Promise<string> | null => {
    const running = active.get(key);
    if (!running) return null;
    return isEqual(running.request, request) ? running.promise : rejected(new ApiError('bad_request', busy));
  };

  const startGeneration = (request: GenerateInput): Promise<string> => {
    const joined = joinRunning(GENERATE, request, 'A trip is already being planned. Cancel it first.');
    if (joined) return joined;
    set({ generation: newRun(request, null) });
    return execute(GENERATE, request, async (signal, onEvent) => {
      const profile = request.profile ?? getProfileForRequest();
      const result = await generateTrip({ ...request, profile }, { signal, onEvent });
      // Cancelled between the last event and here: nothing is created.
      if (signal.aborted) throw abortedError();
      const demo = getConfigSnapshot()?.mode === 'mock' || result.itinerary.generatedBy?.mode === 'mock';
      const trips = useTripsStore.getState();
      const tripId = trips.createTrip(result.itinerary, { origin: demo ? 'demo' : 'local' });
      trips.setServerWarnings(tripId, result.warnings ?? []);
      return { tripId, result };
    });
  };

  const startRefine = (tripId: string, request: RefineInput): Promise<string> => {
    const trips = useTripsStore.getState();
    const trip = Object.hasOwn(trips.trips, tripId) ? trips.trips[tripId] : undefined;
    if (!trip) return rejected(new ApiError('not_found', 'That trip no longer exists.'));
    if (trips.meta[tripId]?.ephemeral) return rejected(new ApiError('bad_request', READ_ONLY_MESSAGE));
    const joined = joinRunning(tripId, request, 'This trip is already being changed. Cancel that first.');
    if (joined) return joined;

    const revision = trips.versions[tripId]?.rev;
    set((s) => ({ refinements: { ...s.refinements, [tripId]: newRun(request, tripId) } }));
    return execute(tripId, request, async (signal, onEvent) => {
      const profile = request.profile ?? getProfileForRequest();
      const body = { ...request, profile, itinerary: itineraryForRequest(trip) };
      const result = await refineTrip(body, { signal, onEvent });
      if (signal.aborted) throw abortedError();
      useTripsStore.getState().syncFromStorage();
      const latest = useTripsStore.getState();
      if (!Object.hasOwn(latest.trips, tripId)) {
        throw new ApiError('not_found', 'The trip was deleted while it was being changed.');
      }
      const replacedEdits = latest.versions[tripId]?.rev !== revision;
      const instruction = request.instruction.trim();
      const short = instruction.length > 60 ? `${instruction.slice(0, 59)}…` : instruction;
      latest.replaceTrip(tripId, result.itinerary, { label: `Refine: ${short}` });
      latest.setServerWarnings(tripId, result.warnings ?? []);
      return { tripId, result, replacedEdits };
    });
  };

  return {
    generation: null,
    refinements: {},
    startGeneration,
    startRefine,

    cancel: (tripId) => {
      const key = tripId ?? GENERATE;
      const running = active.get(key);
      if (!running) return;
      active.delete(key);
      running.controller.abort();
      patch(key, () => ended('cancelled'));
    },

    retry: (tripId) => {
      const run = runOf(tripId ?? GENERATE);
      if (!run || run.status === 'running') return null;
      return tripId === undefined
        ? startGeneration(run.request as GenerateInput)
        : startRefine(tripId, run.request as RefineInput);
    },

    dismiss: (tripId) => {
      if (runOf(tripId ?? GENERATE)?.status === 'running') return;
      if (tripId === undefined) set({ generation: null });
      else {
        set((s) => {
          const refinements = { ...s.refinements };
          delete refinements[tripId];
          return { refinements };
        });
      }
    },
  };
});

/** For tests and sign-out: cancels everything. */
export function resetGenerationStore(): void {
  for (const run of active.values()) run.controller.abort();
  active.clear();
  useGenerationStore.setState({ generation: null, refinements: {} });
}

export const useGeneration = () => useGenerationStore((s) => s.generation);

/** The trip of a finished plan that has not been opened yet, if it is still there. */
export function useUnopenedTrip(): string | null {
  const tripId = useGenerationStore((s) =>
    s.generation?.status === 'succeeded' ? s.generation.tripId : null,
  );
  const exists = useTripsStore((s) => tripId !== null && Object.hasOwn(s.trips, tripId));
  return exists ? tripId : null;
}

export function useRefinement(tripId: string | null | undefined) {
  return useGenerationStore((s) =>
    tripId && Object.hasOwn(s.refinements, tripId) ? s.refinements[tripId] : undefined,
  );
}
