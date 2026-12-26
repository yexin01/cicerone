/**
 * One model turn: pick the model, call it under a deadline, retry what is transient, fall back when the
 * model is busy or not available to this key, and ask again, then others too, when it says nothing.
 * Every provider method is built from these turns.
 *
 * Two rules hold everywhere: nobody is asked again once text has reached the caller, and nothing outlives
 * the caller's abort signal.
 */
import type { Content, GenerateContentConfig } from '@google/genai';
import { anySignal } from '../../lib/abort.ts';
import {
  LlmError,
  type Cache,
  type LlmBaseRequest,
  type LlmTier,
  type LlmUsage,
  type Logger,
} from '../../types.ts';
import { createCalls, raceAbort } from './calls.ts';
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
import { DEFAULT_EFFORT, type Effort, type ModelSelector } from './models.ts';
import { addUsage, createTurnCollector, type Turn } from './response.ts';

/** Per turn, covering retries and model fallback. */
export const TIMEOUT_MS: Record<LlmTier, number> = { smart: 120_000, fast: 60_000 };
/**
 * How long all may be quiet before one more is asked: some requests are taken and then not answered for
 * minutes, or never. Few that go well take this long, and as the first to speak gets the turn, one that
 * was only thinking loses nothing. A caller with a limit of its own has to leave room for this.
 */
const PATIENCE_MS: Record<Effort, number> = { off: 6_000, low: 10_000, medium: 20_000, high: 40_000 };
/** How many calls may work on one request at the same time. */
const MAX_AT_ONCE = 6;
const MAX_RETRIES = 2;
/** A model that asks to wait longer than this is passed over, or left to the caller. */
const MAX_RETRY_DELAY_MS = 10_000;
const DEFAULT_RETRY_BASE_MS = 1000;
const GROUNDING_OFF_TTL_S = 600;
/** How long a busy or silent model is passed over when it does not say so itself. */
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
/** These can come from what the request asks as well as from the model. */
const UNSURE = new Set<FailureKind>(['server', 'gateway_timeout', 'silent']);
/** What would hold for every model, or what the caller has another way for. */
const FINAL = new Set<FailureKind>(['auth', 'network', 'grounding', 'schema_rejected']);

/** See `PATIENCE_MS`. Endless for a video, which takes as long as it takes to watch. */
export function patienceFor(req: Pick<LlmBaseRequest, 'tier' | 'thinking' | 'media'>): number {
  return req.media?.length ? Infinity : PATIENCE_MS[req.thinking ?? DEFAULT_EFFORT[req.tier]];
}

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
  /** Whether the caller gets the text as it comes. */
  streamed: boolean;
  patienceMs: number;
  /** Who has spoken in this conversation so far. Another model goes on with it only if this one cannot. */
  model?: string;
  traits: Omit<RequestTraits, 'modelKnownGood'>;
  request: (model: string) => { contents: Content[]; config: GenerateContentConfig };
  stats: CallStats;
}

export type TextDelta = { type: 'text-delta'; text: string };
export type CompletedTurn = Turn & { model: string };
export type TurnRunner = (spec: TurnSpec) => AsyncGenerator<TextDelta, CompletedTurn>;

function createDeadline(ms: number, caller: AbortSignal | undefined) {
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

  /** One call of one model: the text of each chunk that says anything, a tool call too, then the turn. */
  async function* call(spec: TurnSpec, model: string, signal: AbortSignal): AsyncGenerator<string, Turn> {
    const { contents, config } = spec.request(model);
    // a copy: the agent loop keeps appending to its history
    const params = { model, contents: [...contents], config: { ...config, abortSignal: signal } };
    const collector = createTurnCollector();
    // streamed whoever asks: only that tells a long answer from none at all
    const stream = await raceAbort(client().models.generateContentStream(params), signal);
    const chunks = stream[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await raceAbort(chunks.next(), signal);
        if (next.done) return collector.finish();
        const text = collector.add(next.value);
        if (text !== undefined) yield text;
      }
    } finally {
      // not awaited: a stream stuck on a read must not hold the caller up
      void chunks.return?.()?.then(undefined, () => {});
    }
  }

  function retryDelay(failure: Failure, retries: number): number | undefined {
    if (!TRANSIENT.has(failure.kind) && !ONCE.has(failure.kind)) return undefined;
    if (retries >= MAX_RETRIES || (failure.retryDelayMs ?? 0) > MAX_RETRY_DELAY_MS) return undefined;
    const backoff = retryBaseMs * 2 ** retries * (0.5 + Math.random() / 2);
    return Math.max(backoff, failure.retryDelayMs ?? 0);
  }

  const restMs = ({ kind, retryDelayMs = REST_MS }: Failure): number => {
    if (kind === 'quota_exhausted') return MAX_REST_MS;
    return Math.min(Math.max(retryDelayMs, MIN_REST_MS), MAX_REST_MS);
  };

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
    // a refusal of a request with extras may be about the extras, so the model is not blamed for it
    const scope = [...traits.grounding, ...(traits.media ? ['media'] : [])].join('+') || undefined;
    const calls = createCalls((model, signal) => call(spec, model, signal), deadline.signal);
    /** What to hold against the models passed over once another one has taken the same request. */
    const suspicions: Array<() => void> = [];
    let refusal: Failure | undefined;
    let patience = spec.patienceMs;
    let emitted = false;
    let retries = 0;
    let retriedOddReply = false;
    /** When the limit per minute is over that the model of this conversation has met. */
    let ownBackAt: number | undefined;
    let waitedForOwn = false;

    async function* models(): AsyncGenerator<string> {
      const own = spec.model;
      if (own) yield own;
      for await (const model of selector.candidates(tier, scope)) if (model !== own) yield model;
    }
    /** Whom to ask, one after the other. */
    async function* everyone(): AsyncGenerator<string> {
      let isRepeated = false;
      for await (const model of models()) {
        yield model;
        if (isRepeated || !calls.models().includes(model)) continue;
        // more often a single request hangs than all of a model, so the first silent one gets another
        isRepeated = true;
        yield model;
      }
      yield* calls.models();
    }
    const candidates = everyone();

    const ask = (model: string, opts?: { pauseMs: number; again: boolean }) => {
      // the log names the last model asked, also when the call fails
      stats.model = model;
      calls.ask(model, opts);
    };
    const askNext = async (): Promise<boolean> => {
      const next = await raceAbort(candidates.next(), deadline.signal);
      if (!next.done) ask(next.value);
      return !next.done;
    };

    /** The last resort of a conversation that nobody else can go on with: its own model, once it may. */
    const waitForOwn = (): boolean => {
      if (!spec.model || ownBackAt === undefined || waitedForOwn) return false;
      const pauseMs = Math.max(0, ownBackAt - Date.now());
      if (pauseMs >= deadline.remaining()) return false;
      waitedForOwn = true;
      ask(spec.model, { pauseMs, again: true });
      return true;
    };

    /** Notes for later requests why a model is passed over. */
    const passOver = (model: string, failure: Failure) => {
      const { kind, status } = failure;
      if (isModelUnavailable(kind)) {
        if (kind === 'model_missing' || !scope) selector.markUnavailable(model);
        else suspicions.push(() => selector.markUnavailable(model, scope));
        return;
      }
      const rest = () => selector.rest(model, restMs(failure), scope);
      if (UNSURE.has(kind)) suspicions.push(rest);
      else rest();
      logger.warn('gemini: passing over a busy model', { tier, model, reason: kind, status });
    };

    try {
      await askNext();
      while (calls.size() > 0 || waitForOwn()) {
        const heard = await calls.next(patience);
        if (!heard) {
          // with nobody else to ask, those who have the request get all the time there is
          if (emitted || calls.size() >= MAX_AT_ONCE || !(await askNext())) patience = Infinity;
          continue;
        }

        const { from } = heard;
        if ('next' in heard) {
          for (const model of heard.outwaited) passOver(model, new Failure('silent'));
          if (heard.next.done) {
            const turn = heard.next.value;
            for (const settle of suspicions) settle();
            selector.confirm(tier, from.model, scope);
            stats.model = from.model;
            stats.steps++;
            stats.usage = addUsage(stats.usage, turn.usage);
            return { ...turn, model: from.model };
          }
          if (heard.next.value && spec.streamed) {
            emitted = true;
            yield { type: 'text-delta', text: heard.next.value };
          }
          continue;
        }

        const { error } = heard;
        if (deadline.signal.aborted || error instanceof LlmError) throw error;
        const failure = attribute(classify(error), {
          ...traits,
          modelKnownGood: selector.isKnownGood(from.model),
        });
        stats.detail = failure.detail;
        if (!emitted) {
          const isOwn = from.model === spec.model;
          const elsewhere = isModelUnavailable(failure.kind) || isModelBusy(failure.kind);
          const delay = retryDelay(failure, retries);
          // with another model to turn to, one second chance is enough
          const spent = elsewhere && !isOwn ? from.again : ONCE.has(failure.kind) && retriedOddReply;
          if (delay !== undefined && !spent && delay < deadline.remaining()) {
            retriedOddReply ||= ONCE.has(failure.kind);
            retries++;
            stats.retries++;
            ask(from.model, { pauseMs: delay, again: true });
            continue;
          }
          if (isOwn && failure.kind === 'rate_limited' && failure.retryDelayMs !== undefined) {
            ownBackAt = Date.now() + failure.retryDelayMs;
          }
          if (elsewhere) passOver(from.model, failure);
          // a stranger may not get on with this conversation, and one of several speaks only for itself
          const isStranger = spec.model !== undefined && !isOwn;
          const isOneOfSeveral = calls.size() > 0 && !FINAL.has(failure.kind);
          if (elsewhere || isStranger || isOneOfSeveral) {
            refusal = worthReporting(refusal, failure);
            await askNext();
            continue;
          }
        }
        if (failure.kind === 'grounding') await rememberRefusal(failure, tier);
        throw failure;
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
      calls.hangUp();
      deadline.dispose();
    }
  };
}
