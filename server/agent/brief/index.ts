/**
 * Destination intelligence: the brief and "where should I go?".
 *
 * Foundation version: facts come from providers, prose from one model call. Replace the insides;
 * keep the exports.
 */
import { z } from 'zod';
import type { BriefRequest, BriefResponse, InspireRequest, InspireResponse } from '../../../shared/api.ts';
import {
  DestinationBriefSchema,
  DestinationIdeaSchema,
  type DestinationBrief,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import { requireLlm } from '../../lib/llm.ts';
import { fenceUntrusted, UNTRUSTED_RULE } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { withPayload } from '../payload.ts';

/** The prose part of the brief; everything else comes from data providers. */
const ComposeSchema = DestinationBriefSchema.pick({
  summary: true,
  tipping: true,
  transportTips: true,
  safetyTips: true,
  etiquette: true,
  phrases: true,
  packing: true,
  bestAreas: true,
  entryNote: true,
});

const IdeasSchema = z.object({
  ideas: z.array(DestinationIdeaSchema.omit({ imageUrl: true, location: true })).max(8),
});

/** Every data source of the brief is optional: a failing one leaves its fields out. */
async function optional<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    throwIfAborted(signal);
    return undefined;
  }
}

export async function buildBrief(
  deps: AppDeps,
  req: BriefRequest,
  signal: AbortSignal,
): Promise<BriefResponse> {
  const llm = requireLlm(deps);
  const { destination, startDate, endDate = req.startDate, language } = req;

  const found = await optional(
    async () => (await deps.geocoding.geocode({ query: destination, limit: 1, signal }))[0],
    signal,
  );
  const location = req.location ?? found?.location;
  const countryCode = (req.countryCode ?? found?.countryCode)?.toUpperCase();
  const [country, guide, holidays, events, timeZone] = await Promise.all([
    countryCode ? optional(() => deps.facts.country(countryCode), signal) : undefined,
    optional(() => deps.knowledge.travelGuide(destination, language, signal), signal),
    countryCode && startDate && endDate
      ? optional(() => deps.facts.holidays({ countryCode, start: startDate, end: endDate }), signal)
      : undefined,
    deps.events && startDate && endDate
      ? optional(
          async () =>
            deps.events?.search({
              city: destination,
              countryCode,
              location,
              start: startDate,
              end: endDate,
              limit: 6,
            }),
          signal,
        )
      : undefined,
    location ? optional(() => deps.geocoding.timeZone(location, signal), signal) : undefined,
  ]);

  const code = country?.currencyCode;
  const home = req.homeCurrency?.toUpperCase();
  const fx =
    code && home && code !== home
      ? await optional(() => deps.facts.fx({ base: home, quote: code, signal }), signal)
      : undefined;

  const { block, nonce } = fenceUntrusted(JSON.stringify(guide?.sections ?? {}), { label: 'guide' });
  const composed = await llm.generateObject({
    tier: 'fast',
    purpose: 'brief.compose',
    schema: ComposeSchema,
    system: `You write short, practical destination notes. ${UNTRUSTED_RULE(nonce)}`,
    prompt: withPayload(`Travel guide material:\n${block}`, {
      destination,
      countryName: country?.name,
      startDate,
      endDate,
      passportCountry: req.passportCountry,
      language,
      activityHints: req.activityHints,
    }),
    signal,
  });

  const brief: DestinationBrief = DestinationBriefSchema.parse({
    ...composed.object,
    destination,
    countryCode,
    countryName: country?.name,
    currency: code
      ? {
          code,
          name: country?.currencyName,
          symbol: country?.currencySymbol,
          ...(fx ? { rate: fx.rate, homeCurrency: home, rateDate: fx.date } : {}),
        }
      : undefined,
    languages: country?.languages,
    timeZone: timeZone ?? undefined,
    plugTypes: country?.plugTypes,
    drivingSide: country?.drivingSide,
    emergencyNumber: country?.emergencyNumber,
    holidays: holidays ?? undefined,
    events: events ?? undefined,
    sources: guide ? [{ title: `Wikivoyage: ${guide.title}`, url: guide.url, kind: 'web' }] : [],
    generatedAt: deps.now().toISOString(),
  } satisfies z.input<typeof DestinationBriefSchema>);

  let live: BriefResponse['live'];
  if (deps.env.geminiSearchGrounding) {
    const query = `What should a visitor to ${destination} know ${
      startDate ? `between ${startDate} and ${endDate}` : 'right now'
    }: closures, strikes, events?`;
    const answer = await optional(
      () =>
        llm.generateText({
          tier: 'fast',
          purpose: 'brief.live',
          prompt: query,
          grounding: { googleSearch: true, languageCode: language },
          signal,
        }),
      signal,
    );
    if (answer) {
      live = {
        text: answer.text,
        grounding: {
          sources: answer.sources,
          searchQueries: answer.searchQueries,
          searchEntryPointHtml: answer.searchEntryPointHtml,
        },
        generatedAt: deps.now().toISOString(),
        query,
      };
    }
  }

  return { brief, live };
}

export async function inspire(
  deps: AppDeps,
  req: InspireRequest,
  signal: AbortSignal,
): Promise<InspireResponse> {
  const llm = requireLlm(deps);
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'brief.inspire',
    schema: IdeasSchema,
    system: 'You suggest destinations that fit the traveler.',
    prompt: withPayload('Suggest up to four destinations.', req),
    signal,
  });

  const ideas = await mapLimit(
    result.object.ideas,
    3,
    async (idea) => {
      const [place, article] = await Promise.all([
        optional(() => deps.geocoding.geocode({ query: idea.destination, limit: 1, signal }), signal),
        optional(() => deps.knowledge.summary(idea.destination, 'en', signal), signal),
      ]);
      return { ...idea, location: place?.[0]?.location, imageUrl: article?.thumbnailUrl };
    },
    signal,
  );
  return { ideas };
}
