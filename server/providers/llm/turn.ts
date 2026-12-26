/**
 * One model turn: pick the model, call it under a deadline, retry what is transient, fall back when the
 * model is busy, not available to this key or makes nothing of the request, ask again, then others too,
 * when it says nothing, and wait for a busy one while there is time.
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
import { addUsage, createTurnCollector, silentTurn, type Turn } from './response.ts';
import { createRoster } from './roster.ts';

/** Per turn, covering retries and model fallback. An answer that is still coming in may go on for longer. */
export const TIMEOUT_MS: Record<LlmTier, number> = { smart: 120_000, fast: 60_000 };
/** By how much at most, as a part of that. */
const OVERTIME = 0.5;
/**
 * How long all may be quiet before one more is asked: some requests are taken and then not answered for
 * minutes, or never. Few that go well take this long, and as the first to speak gets the turn, one that
 * was only thinking loses nothing.
 */
const PATIENCE_MS: Record<Effort, number> = { off: 6_000, low: 10_000, medium: 20_000, high: 40_000 };
/** The one asked later needs time to answer too: the most patience, as a part of the caller's limit. */
const PATIENCE_SHARE = 0.25;
/** What one turn may cost, whatever goes wrong. */
const MAX_REQUESTS = 12;
const MAX_RETRIES = 2;
/** How often a turn with nobody left to ask waits for a busy model. */
const MAX_WAITS = 3;
/** A model that asks to wait longer than this, or than one would for its answer, is passed over. */
const MAX_RETRY_DELAY_MS = 10_000;
const DEFAULT_RETRY_BASE_MS = 1000;
const GROUNDING_OFF_TTL_S = 600;
/** How long a busy or silent model comes last when it does not say itself when it is back. */
const REST_MS = 60_000;
const MIN_SHUT_MS = 10_000;
/** A used-up daily quota, which names a delay of seconds as well, is looked at once an hour. */
const MAX_SHUT_MS = 3600_000;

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
/** What holds for every model, or what the caller has another way for. */
const FINAL = new Set<FailureKind>(['auth', 'network', 'grounding', 'schema_rejected']);

/** Failures that pass with time, so that the model is worth waiting for when there is nobody else. */
const PASSES = new Set<FailureKind>(['rate_limited', 'overloaded', 'server']);
/** How much longer the model of a conversation is waited for than another one, to keep its thoughts. */
const OWN_MODEL_WORTH_MS = 5_000;
/** The most that a wait has to leave for the answer after it. */
const MAX_ANSWER_ROOM_MS = 20_000;

/** See `PATIENCE_MS`. Endless for a video, which takes as long as it takes to watch. */
export function patienceFor(req: Pick<LlmBaseRequest, 'tier' | 'thinking' | 'media' | 'budgetMs'>): number {
  if (req.media?.length) return Infinity;
  const usual = PATIENCE_MS[req.thinking ?? DEFAULT_EFFORT[req.tier]];
  return Math.min(usual, (req.budgetMs ?? Infinity) * PATIENCE_SHARE);
}

/** What one provider call did, for its log line. */
export interface CallStats {
  /** Who was heard last. */
  model?: string;
  /** How many requests went to each model. */
  asked: Record<string, number>;
  steps: number;
  retries: number;
  usage?: LlmUsage;
  detail?: string;
  /** How long the first word took, from the request that brought it: what patience is measured against. */
  firstWordMs?: number;
}

export interface TurnSpec {
  tier: LlmTier;
  signal?: AbortSignal;
  /** Whether the caller gets the text as it comes. */
  streamed: boolean;
  patienceMs: number;
  /** When the caller stops waiting, if it has a limit of its own. */
  dueAt?: number;
  /** Who has spoken in this conversation so far. Another model goes on with it only if this one cannot. */
  model?: string;
  /** The answer has been given already, so that a turn without a word is one as well. */
  mayBeEmpty?: boolean;
  traits: Omit<RequestTraits, 'modelKnownGood' | 'extrasKnownGood'>;
  request: (model: string) => { contents: Content[]; config: GenerateContentConfig };
  stats: CallStats;
}

export type TextDelta = { type: 'text-delta'; text: string };
export type CompletedTurn = Turn & { model: string };
export type TurnRunner = (spec: TurnSpec) => AsyncGenerator<TextDelta, CompletedTurn>;

function createDeadline(ms: number, caller: AbortSignal | undefined) {
  const controller = new AbortController();
  const latest = Date.now() + ms * (1 + OVERTIME);
  let endsAt = Date.now() + ms;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    const left = endsAt - Date.now();
    if (left > 0) timer = setTimeout(watch, left);
    else controller.abort();
  };
  watch();
  return {
    signal: anySignal([caller, controller.signal]),
    expired: () => controller.signal.aborted,
    remaining: () => endsAt - Date.now(),
    /** Leaves at least so much time from now on, as far as there is any. */
    extend: (leftMs: number) => {
      endsAt = Math.max(endsAt, Math.min(latest, Date.now() + leftMs));
    },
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
    const collector = createTurnCollector({ mayBeEmpty: spec.mayBeEmpty });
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

  function retryDelay(failure: Failure, retries: number, patienceMs: number): number | undefined {
    if (!TRANSIENT.has(failure.kind) && !ONCE.has(failure.kind)) return undefined;
    const askedMs = failure.retryDelayMs ?? 0;
    if (retries >= MAX_RETRIES || askedMs > Math.min(MAX_RETRY_DELAY_MS, patienceMs)) return undefined;
    return Math.max(retryBaseMs * 2 ** retries * (0.5 + Math.random() / 2), askedMs);
  }

  /** How long a model said it cannot serve, if it did. */
  const shutMs = ({ kind, retryDelayMs }: Failure): number | undefined => {
    if (kind === 'quota_exhausted') return MAX_SHUT_MS;
    if (retryDelayMs === undefined) return undefined;
    return Math.min(Math.max(retryDelayMs, MIN_SHUT_MS), MAX_SHUT_MS);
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
    const calls = createCalls((model, signal) => call(spec, model, signal), {
      signal: deadline.signal,
      patienceMs: spec.patienceMs,
    });
    const roster = createRoster({ selector, tier, scope, own: spec.model });
    /** What to hold against the models passed over once another one has taken the same request. */
    const suspicions: Array<() => void> = [];
    let refusal: Failure | undefined;
    let emitted = false;
    let retries = 0;
    /** How many connections in a row have come to nothing. */
    let lost = 0;
    let retriedOddReply = false;
    /** Whether somebody was passed over as busy or not available, which others may not be. */
    let passedOver = false;
    /** Those that were busy, in the order they said no, with when they said they are back. */
    const backAt = new Map<string, number | undefined>();
    let waits = 0;

    const mayAsk = () => !emitted && roster.size() < MAX_REQUESTS;
    const ask = (model: string, opts?: { pauseMs: number; again: boolean }) => {
      roster.note(model);
      stats.asked[model] = (stats.asked[model] ?? 0) + 1;
      calls.ask(model, opts);
    };

    /** Asks somebody who does not know the request yet. */
    const askFresh = async (mayLookUp: boolean) => {
      let model = roster.fresh();
      // worth the wait only with nobody left to listen to in the meantime
      if (!model && mayLookUp && calls.size() === 0) {
        await raceAbort(roster.lookUp(), deadline.signal);
        model = roster.fresh();
      }
      if (model && mayAsk()) ask(model);
    };

    /** How long a wait may be and still leave time for the answer. */
    const room = () =>
      Math.min(deadline.remaining(), (spec.dueAt ?? Infinity) - Date.now()) -
      Math.min(spec.patienceMs, MAX_ANSWER_ROOM_MS);

    /** For one that did not say: longer each time, counted from when there is nobody else. */
    const backoff = () => retryBaseMs * 2 ** (waits + 1) * (0.5 + Math.random() / 2);

    /**
     * The last resort when nobody can be asked: the busy one that is due first gets another try, unless
     * the model of the conversation is due about as soon.
     */
    const waitForSomeone = (): boolean => {
      if (!mayAsk() || waits >= MAX_WAITS) return false;
      const soon = Date.now() + backoff();
      const latest = Date.now() + room();
      const due = [...backAt]
        .map(([model, at]) => [model, at ?? soon] as const)
        .filter(([, at]) => at <= latest)
        .sort(([, a], [, b]) => a - b);
      const [first] = due;
      if (!first) return false;
      const own = due.find(([model]) => model === spec.model);
      const [model, at] = own && own[1] <= first[1] + OWN_MODEL_WORTH_MS ? own : first;
      backAt.delete(model);
      waits++;
      stats.retries++;
      ask(model, { pauseMs: Math.max(0, at - Date.now()), again: true });
      return true;
    };

    /** The turn of a model that has nothing to add to an answer already given. */
    const nothingToAdd = (model: string): CompletedTurn => {
      stats.steps++;
      return { ...silentTurn(), model };
    };

    /** Notes for later requests why a model is passed over. */
    const passOver = (model: string, failure: Failure) => {
      const { kind, status } = failure;
      if (isModelUnavailable(kind)) {
        if (kind === 'model_missing' || !scope) selector.markUnavailable(model);
        else suspicions.push(() => selector.markUnavailable(model, scope));
        return;
      }
      const ms = shutMs(failure);
      const rest = () =>
        ms === undefined ? selector.rest(model, REST_MS, scope) : selector.shut(model, ms, scope);
      if (UNSURE.has(kind)) suspicions.push(rest);
      else rest();
      logger.warn('gemini: passing over a busy model', { tier, model, reason: kind, status });
    };

    try {
      await askFresh(true);
      while (calls.size() > 0 || waitForSomeone()) {
        const heard = await calls.next();
        if (!heard) {
          // the answer has been given: who says nothing more has nothing to add
          if (spec.mayBeEmpty && !emitted) return nothingToAdd(calls.models()[0]!);
          // those who have the request may still answer it
          const another = mayAsk() ? roster.another(calls.models()) : undefined;
          if (another) ask(another);
          continue;
        }

        const { from } = heard;
        stats.model = from.model;
        if ('next' in heard) {
          stats.firstWordMs ??= Date.now() - from.askedAt;
          lost = 0;
          for (const model of heard.outwaited) passOver(model, new Failure('silent'));
          deadline.extend(spec.patienceMs);
          if (heard.next.done) {
            const turn = heard.next.value;
            for (const settle of suspicions) settle();
            selector.confirm(tier, from.model, scope);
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
          extrasKnownGood: selector.isKnownGood(from.model, scope),
        });
        const { kind } = failure;
        stats.detail = failure.detail;
        stats.usage = addUsage(stats.usage, failure.usage);
        lost = kind === 'network' ? lost + 1 : 0;
        // the answer has been given: whatever keeps a model from adding to it is no reason to go on
        if (spec.mayBeEmpty && !emitted) {
          logger.warn('gemini: no words after the answer', { tier, model: from.model, reason: kind });
          return nothingToAdd(from.model);
        }
        if (!emitted) {
          const isOwn = from.model === spec.model;
          const elsewhere = isModelUnavailable(kind) || isModelBusy(kind);
          const delay = retryDelay(failure, lost ? lost - 1 : retries, spec.patienceMs);
          // with another model to turn to, one second chance is enough
          const spent = elsewhere && !isOwn ? from.again : ONCE.has(kind) && retriedOddReply;
          if (delay !== undefined && !spent && delay < deadline.remaining() && mayAsk()) {
            retriedOddReply ||= ONCE.has(kind);
            if (!lost) retries++;
            stats.retries++;
            ask(from.model, { pauseMs: delay, again: true });
            continue;
          }
          if (PASSES.has(kind)) {
            backAt.delete(from.model);
            const stated = failure.retryDelayMs;
            backAt.set(from.model, stated === undefined ? undefined : Date.now() + stated);
          }
          if (elsewhere) {
            passOver(from.model, failure);
            passedOver = true;
          }
          // what one model makes nothing of may be no trouble to another
          const isOdd = kind === 'truncated' || ONCE.has(kind);
          // a stranger may not get on with this conversation, and one of several speaks only for itself
          const isStranger = spec.model !== undefined && !isOwn;
          const isOneOfSeveral = calls.models().some((model) => model !== from.model);
          if (elsewhere || isOdd || ((isStranger || isOneOfSeveral) && !FINAL.has(kind))) {
            refusal = worthReporting(refusal, failure);
            // a busy one may get on with it later, if everybody else is silent
            if (!isModelBusy(kind)) roster.drop(from.model);
            // the list of this key is read once somebody cannot serve, and others are still worth asking
            await askFresh(passedOver);
            continue;
          }
        }
        // too late for this answer, but the next request does better with another model
        if (emitted && isModelBusy(kind)) passOver(from.model, failure);
        if (kind === 'grounding') await rememberRefusal(failure, tier);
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
