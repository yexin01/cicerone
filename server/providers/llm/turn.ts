/**
 * One model turn: pick the model, call it under a deadline, retry what is transient, fall back when the
 * model is busy or not available to this key. Every provider method is built from these turns.
 *
 * Two rules hold everywhere: nothing is retried once text has reached the caller, and nothing outlives
 * the caller's abort signal.
 */
import type { Content, GenerateContentConfig } from '@google/genai';
import { anySignal } from '../../lib/abort.ts';
import { LlmError, type Cache, type LlmTier, type LlmUsage, type Logger } from '../../types.ts';
import type { GeminiClientLike } from './client.ts';
import {
  attribute,
  classify,
  Failure,
  isModelBusy,
  isModelUnavailable,
  type FailureKind,
  type GroundingTool,
  type RequestTraits,
  worthReporting,
} from './errors.ts';
import type { ModelSelector } from './models.ts';
import { addUsage, createTurnCollector, type Turn } from './response.ts';

/** Per turn, covering retries and model fallback. */
export const TIMEOUT_MS: Record<LlmTier, number> = { smart: 120_000, fast: 60_000 };
const MAX_RETRIES = 2;
/** A model that asks to wait longer than this is passed over, or left to the caller. */
const MAX_RETRY_DELAY_MS = 10_000;
/** A conversation is tied to its model: it sits out a limit per minute, or all its steps were in vain. */
const MAX_TIED_RETRY_DELAY_MS = 65_000;
const DEFAULT_RETRY_BASE_MS = 1000;
const GROUNDING_OFF_TTL_S = 600;
/** How long a busy model is passed over when it does not say so itself. */
const REST_MS = 60_000;
const MIN_REST_MS = 10_000;
/** A used-up daily quota, which names a delay of seconds as well, is looked at once an hour. */
const MAX_REST_MS = 3600_000;

const TRANSIENT = new Set<FailureKind>([
  'rate_limited',
  'overloaded',
  'server',
  'gateway_timeout',
  'network',
  'truncated',
]);
/** Odd replies get one more chance. */
const ONCE = new Set<FailureKind>(['empty', 'bad_reply']);

/** What one provider call did, for its log line. */
export interface CallStats {
  model?: string;
  steps: number;
  retries: number;
  usage?: LlmUsage;
  detail?: string;
}

export interface TurnSpec {
  tier: LlmTier;
  signal?: AbortSignal;
  streamed: boolean;
  /** Set once the conversation has a reply: thought signatures tie it to that model. */
  model?: string;
  traits: Omit<RequestTraits, 'modelKnownGood'>;
  request: (model: string) => { contents: Content[]; config: GenerateContentConfig };
  stats: CallStats;
}

export type TextDelta = { type: 'text-delta'; text: string };
export type CompletedTurn = Turn & { model: string };
export type TurnRunner = (spec: TurnSpec) => AsyncGenerator<TextDelta, CompletedTurn>;

/** Settles with `promise`, or rejects as soon as `signal` aborts, whether or not the work listens. */
export function raceAbort<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Failure('aborted'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return raceAbort(waited, signal).finally(() => clearTimeout(timer));
}

export function createDeadline(ms: number, caller: AbortSignal | undefined) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const endsAt = Date.now() + ms;
  return {
    signal: anySignal([caller, controller.signal]),
    expired: () => controller.signal.aborted,
    remaining: () => endsAt - Date.now(),
    dispose: () => clearTimeout(timer),
  };
}

const groundingKey = (tool: GroundingTool, tier: LlmTier) => `llm:gemini:no-grounding:${tool}:${tier}`;

export function createTurnRunner(deps: {
  client: () => GeminiClientLike;
  selector: ModelSelector;
  cache: Cache;
  logger: Logger;
  /** First backoff step; tests shorten it. */
  retryBaseMs?: number;
}): TurnRunner {
  const { client, selector, cache, logger } = deps;
  const retryBaseMs = deps.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;

  async function* attempt(
    spec: TurnSpec,
    model: string,
    signal: AbortSignal,
    progress: { emitted: boolean },
  ): AsyncGenerator<TextDelta, Turn> {
    const release = new AbortController();
    const attemptSignal = anySignal([signal, release.signal]);
    const { contents, config } = spec.request(model);
    // a copy: the agent loop keeps appending to its history
    const params = { model, contents: [...contents], config: { ...config, abortSignal: attemptSignal } };
    const collector = createTurnCollector();
    try {
      const { models } = client();
      if (!spec.streamed) {
        collector.add(await raceAbort(models.generateContent(params), attemptSignal));
      } else {
        const stream = await raceAbort(models.generateContentStream(params), attemptSignal);
        const chunks = stream[Symbol.asyncIterator]();
        try {
          for (;;) {
            const next = await raceAbort(chunks.next(), attemptSignal);
            if (next.done) break;
            const text = collector.add(next.value);
            if (!text) continue;
            progress.emitted = true;
            yield { type: 'text-delta', text };
          }
        } finally {
          // not awaited: a stream stuck on a read must not hold the caller up
          void chunks.return?.()?.then(undefined, () => {});
        }
      }
      return collector.finish({ streamed: spec.streamed });
    } finally {
      // closes the connection when the caller stopped listening
      release.abort();
    }
  }

  function retryDelay(failure: Failure, retries: number, longest: number): number | undefined {
    if (!TRANSIENT.has(failure.kind) && !ONCE.has(failure.kind)) return undefined;
    if (retries >= MAX_RETRIES || (failure.retryDelayMs ?? 0) > longest) return undefined;
    const backoff = retryBaseMs * 2 ** retries * (0.5 + Math.random() / 2);
    return Math.max(backoff, failure.retryDelayMs ?? 0);
  }

  const restMs = ({ kind, retryDelayMs = REST_MS }: Failure): number =>
    kind === 'quota_exhausted' ? MAX_REST_MS : Math.min(Math.max(retryDelayMs, MIN_REST_MS), MAX_REST_MS);

  async function rememberRefusal(failure: Failure, tier: LlmTier): Promise<void> {
    for (const tool of failure.tools ?? []) {
      await cache.set(groundingKey(tool, tier), true, GROUNDING_OFF_TTL_S);
    }
    logger.warn('gemini: grounding is not available', { tier, tools: failure.tools, status: failure.status });
  }

  return async function* runTurn(spec) {
    const { tier, traits, stats } = spec;
    if (spec.signal?.aborted) throw new Failure('aborted');
    for (const tool of traits.grounding) {
      if (await cache.get(groundingKey(tool, tier))) throw new Failure('grounding');
    }

    const deadline = createDeadline(TIMEOUT_MS[tier], spec.signal);
    const progress = { emitted: false };
    // a refusal of a request with extras may be about the extras, so the model is not blamed for it
    const scope = [...traits.grounding, ...(traits.media ? ['media'] : [])].join('+') || undefined;
    /** What to hold against the models passed over once another one has taken the same request. */
    const suspicions: Array<() => void> = [];
    let refusal: Failure | undefined;
    let retries = 0;
    let retriedOddReply = false;

    /** Notes for later requests why a model is passed over. */
    const passOver = (model: string, failure: Failure) => {
      refusal = worthReporting(refusal, failure);
      const { kind, status } = failure;
      if (isModelUnavailable(kind)) {
        if (kind === 'model_missing' || !scope) selector.markUnavailable(model);
        else suspicions.push(() => selector.markUnavailable(model, scope));
        return;
      }
      const rest = () => selector.rest(model, restMs(failure), scope);
      // an internal error or a timeout on their side can also come from what this request asks
      if (kind === 'server' || kind === 'gateway_timeout') suspicions.push(rest);
      else rest();
      logger.warn('gemini: passing over a busy model', { tier, model, reason: kind, status });
    };

    try {
      const candidates = spec.model ? [spec.model][Symbol.iterator]() : selector.candidates(tier, scope);
      for (;;) {
        const candidate = await raceAbort(Promise.resolve(candidates.next()), deadline.signal);
        if (candidate.done) break;
        const model = candidate.value;

        // the log names the last model tried, also when the call fails
        stats.model = model;
        let retriedHere = false;
        for (;;) {
          try {
            const turn = yield* attempt(spec, model, deadline.signal, progress);
            for (const settle of suspicions) settle();
            selector.confirm(tier, model, scope);
            stats.steps++;
            stats.usage = addUsage(stats.usage, turn.usage);
            return { ...turn, model };
          } catch (err) {
            if (deadline.signal.aborted || err instanceof LlmError) throw err;
            const failure = attribute(classify(err), {
              ...traits,
              modelKnownGood: selector.isKnownGood(model),
            });
            stats.detail = failure.detail;
            if (!progress.emitted) {
              const elsewhere = isModelUnavailable(failure.kind) || isModelBusy(failure.kind);
              const tied = spec.model !== undefined;
              const delay = retryDelay(failure, retries, tied ? MAX_TIED_RETRY_DELAY_MS : MAX_RETRY_DELAY_MS);
              // with another model to turn to, one second chance is enough
              const spent = elsewhere && !tied ? retriedHere : ONCE.has(failure.kind) && retriedOddReply;
              if (delay !== undefined && !spent && delay < deadline.remaining()) {
                retriedOddReply ||= ONCE.has(failure.kind);
                retriedHere = true;
                retries++;
                stats.retries++;
                await sleep(delay, deadline.signal);
                continue;
              }
              if (elsewhere) {
                passOver(model, failure);
                if (!tied) break;
                // the day is over for this model only: asked again, another one starts the conversation
                if (failure.kind === 'quota_exhausted') throw new Failure('rate_limited', failure);
              }
            }
            if (failure.kind === 'grounding') await rememberRefusal(failure, tier);
            throw failure;
          }
        }
      }

      const failure = refusal ?? new Failure('model_missing');
      const refused = isModelUnavailable(failure.kind) && failure.kind !== 'model_missing';
      // every model refused a grounded request: the tool is what they refuse
      if (traits.grounding.length > 0 && (refused || failure.kind === 'quota_exhausted')) {
        const grounding = new Failure('grounding', { status: failure.status, tools: traits.grounding });
        await rememberRefusal(grounding, tier);
        throw grounding;
      }
      throw failure;
    } catch (err) {
      if (spec.signal?.aborted) throw new Failure('aborted');
      if (deadline.expired()) throw new Failure('timeout');
      throw err;
    } finally {
      deadline.dispose();
    }
  };
}
