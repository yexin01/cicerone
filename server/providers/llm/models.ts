/**
 * Which model serves which tier, and what each model accepts. Nothing outside `server/providers/llm`
 * names a model.
 */
import { ThinkingLevel } from '@google/genai';
import type { Cache, Env, LlmBaseRequest, LlmTier, Logger } from '../../types.ts';
import type { GeminiClientLike } from './client.ts';

/** Preferred model first, then fallbacks (paid-only models lead the smart tier). */
export const MODEL_CHAINS: Record<LlmTier, readonly string[]> = {
  smart: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'],
  fast: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
};

/* Capabilities ---------------------------------------------------------------------------------- */

const { MINIMAL, LOW, MEDIUM, HIGH, XHIGH } = ThinkingLevel;
const ORDER = [MINIMAL, LOW, MEDIUM, HIGH, XHIGH];

const THINKING_LEVELS: Record<string, readonly ThinkingLevel[]> = {
  'gemini-4-carbon': [LOW, MEDIUM, HIGH],
  'gemini-4-neon': [LOW, MEDIUM, HIGH, XHIGH],
  'gemini-4-hydrogen': [LOW, MEDIUM, HIGH, XHIGH],
  'gemini-helium': ORDER,
  'gemini-3.5-flash-lite': [MINIMAL, LOW, MEDIUM, HIGH],
};

export type Effort = NonNullable<LlmBaseRequest['thinking']>;

const WANTED: Record<Effort, ThinkingLevel> = { off: MINIMAL, low: LOW, medium: MEDIUM, high: HIGH };
export const DEFAULT_EFFORT: Record<LlmTier, Effort> = { smart: 'medium', fast: 'low' };

/**
 * The supported level nearest to the requested effort (`off` is the lowest one: these models cannot
 * turn thinking off). `undefined` for a model we know nothing about, so the server default applies.
 */
export function thinkingLevelFor(model: string, tier: LlmTier, effort?: Effort): ThinkingLevel | undefined {
  const known = Object.keys(THINKING_LEVELS).find((id) => model === id || model.startsWith(`${id}-`));
  const wanted = ORDER.indexOf(WANTED[effort ?? DEFAULT_EFFORT[tier]]);
  return [...(THINKING_LEVELS[known ?? ''] ?? [])].sort(
    (a, b) => Math.abs(ORDER.indexOf(a) - wanted) - Math.abs(ORDER.indexOf(b) - wanted),
  )[0];
}

/** Gemini 3.6 and newer ignore sampling parameters (and some reject them). */
export function acceptsTemperature(model: string): boolean {
  return /^gemini-(1|2)\.|^gemini-3(\.[0-5])?(-|$)/.test(model);
}

/** A response schema together with Search or URL context is a preview feature of Gemini 3 and later. */
export function supportsStructuredGrounding(model: string): boolean {
  return /^gemini-(?![12]\.)/.test(model);
}

export function supportsRemoteMedia(model: string): boolean {
  return /^(models\/)?gemini-/.test(model);
}

/** The one place that picks the API version: stable `v1`, `v1beta` only where something needs it. */
export function apiVersionFor(model: string, previewFeature: boolean): 'v1' | 'v1beta' {
  return previewFeature || /preview|-exp\b|-latest$/.test(model) ? 'v1beta' : 'v1';
}

/* Last resort: pick from the model list --------------------------------------------------------- */

const UNSUITABLE =
  /-latest$|image|tts|audio|live|embedding|robotics|transcribe|lyria|veo|imagen|computer-use|deep-research|antigravity|omni|banana|customtools/;
const RETIRED = /^gemini-(1|2)\.|^gemini-3-pro-preview|^gemini-4-argon|^gemini-3\.[57]-flash$/;

const FAMILIES: Record<LlmTier, readonly RegExp[]> = {
  smart: [
    /^gemini-4-(neon|carbon)/,
    /^gemini-4-/,
    /^gemini-helium/,
    /^gemini-3\.[68]-flash(?!-lite)/,
    /^gemini-3\.\d-pro/,
    /flash-lite/,
  ],
  fast: [
    /^gemini-helium/,
    /^gemini-4-hydrogen/,
    /^gemini-3\.[68]-flash(?!-lite)/,
    /flash-lite/,
    /flash/,
    /^gemini-4-/,
  ],
};

export function rankModels(ids: readonly string[], tier: LlmTier): string[] {
  const rank = (id: string) => {
    const at = FAMILIES[tier].findIndex((family) => family.test(id));
    return at < 0 ? FAMILIES[tier].length : at;
  };
  return ids
    .filter((id) => id.startsWith('gemini-') && !UNSUITABLE.test(id) && !RETIRED.test(id))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        Number(a.includes('preview')) - Number(b.includes('preview')) ||
        b.localeCompare(a),
    );
}

/* Selection ------------------------------------------------------------------------------------- */

const LIST_KEY = 'llm:gemini:models';
const LIST_TTL_S = 3600;
const LIST_FAILURE_TTL_S = 60;
const LIST_TIMEOUT_MS = 10_000;
/** A refused model is tried again later: billing or quota may have been switched on. */
const UNAVAILABLE_MS = 3600_000;
const MAX_LISTED_FALLBACKS = 3;

export interface ModelSelector {
  /**
   * Models to try for one request, best first. The model list is only fetched when the chain fails.
   * `scope` names the extras of the request (grounding tools, media) that a model may refuse on their own.
   */
  candidates(tier: LlmTier, scope?: string): AsyncGenerator<string>;
  /**
   * The model answered: it goes first for this tier and scope from now on, unless it only stands in for a
   * better one that rests.
   */
  confirm(tier: LlmTier, model: string, scope?: string): void;
  /** Without a scope the model is skipped for every request. */
  markUnavailable(model: string, scope?: string): void;
  /** Leaves a model that is overloaded or out of quota alone for a while. It keeps its place. */
  rest(model: string, ms: number, scope?: string): void;
  /** Whether the model has answered before. */
  isKnownGood(model: string): boolean;
  /** The id in use for a tier, or the one that would be tried first. Never throws. */
  resolve(tier: LlmTier): Promise<string>;
}

export function createModelSelector(opts: {
  env: Env;
  client: () => GeminiClientLike;
  cache: Cache;
  logger: Logger;
  now: () => Date;
}): ModelSelector {
  const { env, client, cache, logger, now } = opts;
  /** Keyed by tier and scope, so a model skipped for one kind of request still serves the others. */
  const confirmed = new Map<string, string>();
  const answered = new Set<string>();
  /** Until when a model is not asked, by model or by model and scope: refused, or only busy. */
  const unavailable = new Map<string, number>();
  const resting = new Map<string, number>();
  const warned = new Set<string>();
  let listing: Promise<string[]> | undefined;

  const pinned: Record<LlmTier, string | undefined> = {
    smart: env.geminiModelSmart?.replace(/^models\//, ''),
    fast: env.geminiModelFast?.replace(/^models\//, ''),
  };
  const chain = (tier: LlmTier): string[] => {
    const pin = pinned[tier];
    return [...new Set(pin ? [pin, ...MODEL_CHAINS[tier]] : MODEL_CHAINS[tier])];
  };
  const slot = (tier: LlmTier, scope = '') => `${tier} ${scope}`;
  const ranked = (tier: LlmTier, scope?: string): string[] => {
    const known = confirmed.get(slot(tier, scope)) ?? confirmed.get(slot(tier));
    return [...new Set(known ? [known, ...chain(tier)] : chain(tier))];
  };

  const entry = (model: string, scope?: string) => (scope ? `${model} ${scope}` : model);
  const until = (map: Map<string, number>, model: string, scope?: string) =>
    Math.max(map.get(model) ?? 0, map.get(entry(model, scope)) ?? 0);
  const backAt = (model: string, scope?: string) =>
    Math.max(until(unavailable, model, scope), until(resting, model, scope));
  const isResting = (model: string, scope?: string) => until(resting, model, scope) > now().getTime();
  const isOut = (model: string, scope?: string) => backAt(model, scope) > now().getTime();

  const fetchList = async (): Promise<string[]> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
    try {
      const pager = await client().models.list({
        config: { pageSize: 100, abortSignal: controller.signal },
      });
      const ids: string[] = [];
      for await (const model of pager) {
        if (model.name && model.supportedActions?.includes('generateContent')) {
          ids.push(model.name.replace(/^models\//, ''));
        }
      }
      await cache.set(LIST_KEY, ids, LIST_TTL_S);
      return ids;
    } catch {
      logger.debug('gemini: the model list could not be read');
      await cache.set(LIST_KEY, [], LIST_FAILURE_TTL_S);
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const listed = async (): Promise<string[]> => {
    const hit = await cache.get<string[]>(LIST_KEY);
    if (hit) return hit;
    listing ??= fetchList().finally(() => {
      listing = undefined;
    });
    return listing;
  };

  return {
    async *candidates(tier, scope) {
      const all = ranked(tier, scope);
      let offered = 0;
      for (const model of all) {
        if (isOut(model, scope)) continue;
        offered++;
        yield model;
      }

      let extras = 0;
      for (const model of rankModels(await listed(), tier)) {
        if (extras >= MAX_LISTED_FALLBACKS) break;
        if (all.includes(model) || isOut(model, scope)) continue;
        extras++;
        yield model;
      }
      if (offered + extras > 0) return;

      // everything was refused recently: ask again rather than give up without a request
      yield* all.sort((a, b) => backAt(a, scope) - backAt(b, scope));
    },

    confirm(tier, model, scope) {
      answered.add(model);
      for (const key of [model, entry(model, scope)]) {
        unavailable.delete(key);
        resting.delete(key);
      }
      const all = ranked(tier, scope);
      const ahead = all.includes(model) ? all.slice(0, all.indexOf(model)) : all;
      if (!ahead.some((other) => isResting(other, scope))) confirmed.set(slot(tier, scope), model);

      const preferred = chain(tier)[0];
      if (model !== preferred && !warned.has(`${tier}:${model}`)) {
        warned.add(`${tier}:${model}`);
        logger.warn('gemini: using a fallback model', { tier, model, preferred });
      }
    },

    markUnavailable(model, scope) {
      unavailable.set(entry(model, scope), now().getTime() + UNAVAILABLE_MS);
      if (scope) return;
      answered.delete(model);
      for (const [key, value] of confirmed) if (value === model) confirmed.delete(key);
    },

    rest(model, ms, scope) {
      resting.set(entry(model, scope), now().getTime() + ms);
    },

    isKnownGood: (model) => answered.has(model),

    async resolve(tier) {
      // what has answered, or what the owner asked for, needs no lookup
      const settled = [confirmed.get(slot(tier)), pinned[tier]].find((model) => model && !isOut(model));
      if (settled) return settled;
      const available = await listed().catch((): string[] => []);
      const wanted = chain(tier).filter((model) => !isOut(model));
      return (
        wanted.find((model) => available.includes(model)) ?? rankModels(available, tier)[0] ?? chain(tier)[0]!
      );
    },
  };
}
