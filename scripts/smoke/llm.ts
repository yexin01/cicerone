/**
 * Live check of the Gemini provider with your own key. Costs a handful of small requests.
 *
 *   node --env-file-if-exists=.env scripts/smoke/llm.ts
 *
 * Set GEMINI_MAPS_GROUNDING=1 to check Maps grounding too.
 */
import { z } from 'zod';
import { loadEnv } from '../../server/env.ts';
import { createMemoryCache } from '../../server/lib/cache.ts';
import { createHttp } from '../../server/lib/http.ts';
import { createLogger } from '../../server/lib/logger.ts';
import { createGeminiProvider } from '../../server/providers/llm/gemini.ts';
import { LlmError, type LlmAgentEvent, type LlmTier } from '../../server/types.ts';
import { ItineraryOpSchema } from '../../shared/ops.ts';

const env = loadEnv();
const say = (line = '') => process.stdout.write(`${line}\n`);

/** Warnings from the provider (fallbacks, refused schemas) are part of the result. */
let warnings: string[] = [];
const logger = createLogger({
  level: 'warn',
  sink: (line) => warnings.push(line),
});
const llm = createGeminiProvider({
  env,
  cache: createMemoryCache(),
  logger,
  http: createHttp({ userAgent: 'cicerone-smoke', logger }),
  now: () => new Date(),
});

if (!llm) {
  say('Skipped: no Gemini key. Set GEMINI_API_KEY (for example in .env) and run');
  say('  node --env-file-if-exists=.env scripts/smoke/llm.ts');
  process.exit(0);
}

try {
  await fetch('https://generativelanguage.googleapis.com/', { signal: AbortSignal.timeout(8000) });
} catch {
  say('Skipped: generativelanguage.googleapis.com cannot be reached from here.');
  say('(Behind an HTTP proxy, run with NODE_USE_ENV_PROXY=1.)');
  process.exit(0);
}

let failures = 0;

/** Runs one check; it returns a short description of what it saw, or throws. */
async function check(name: string, run: () => Promise<string>, optional: string[] = []): Promise<void> {
  warnings = [];
  const started = Date.now();
  const report = (verdict: string, detail: string) =>
    say(`${verdict.padEnd(4)}  ${name} (${Date.now() - started} ms)  ${detail}`);
  try {
    report('pass', await run());
  } catch (err) {
    const code = err instanceof LlmError ? err.code : undefined;
    const message = err instanceof Error ? err.message : String(err);
    if (code && optional.includes(code)) report('skip', `${code}: ${message}`);
    else {
      failures++;
      report('FAIL', code ? `${code}: ${message}` : message);
    }
  }
  for (const line of warnings) say(`        ${line}`);
}

function expect(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}

const signal = () => AbortSignal.timeout(150_000);

const models = await llm.describe();
say(`Configured tiers: smart=${models.smart}  fast=${models.fast}`);
say();

for (const tier of ['smart', 'fast'] satisfies LlmTier[]) {
  await check(`${tier}: generateText`, async () => {
    const result = await llm.generateText({ tier, prompt: 'Name the capital of Italy.', signal: signal() });
    expect(/rom/i.test(result.text), `unexpected answer: ${result.text.slice(0, 80)}`);
    return `model=${result.model} tokens=${result.usage?.totalTokens ?? '?'}`;
  });
}

await check('fast: streamText', async () => {
  let deltas = 0;
  let model = '';
  for await (const event of llm.streamText({
    tier: 'fast',
    prompt: 'List five sights in Rome, one per line.',
    signal: signal(),
  })) {
    if (event.type === 'text-delta') deltas++;
    else model = event.result.model;
  }
  expect(deltas > 0 && model, 'no text arrived');
  return `model=${model} chunks=${deltas}`;
});

const Day = z.object({
  city: z.string().min(1),
  days: z
    .array(
      z.object({
        date: z.iso.date(),
        note: z.string().nullable(),
        stops: z
          .array(
            z.object({
              name: z.string().min(1).max(80),
              kind: z.enum(['food', 'culture', 'nature']),
              startTime: z.string().regex(/^\d{2}:\d{2}$/),
              minutes: z.number().int().positive(),
              transfer: z
                .discriminatedUnion('mode', [
                  z.object({ mode: z.literal('walk'), meters: z.number().int().min(0) }),
                  z.object({ mode: z.literal('transit'), line: z.string() }),
                ])
                .optional(),
            }),
          )
          .min(2)
          .max(4),
      }),
    )
    .min(1)
    .max(2),
});

for (const tier of ['smart', 'fast'] satisfies LlmTier[]) {
  await check(`${tier}: generateObject with a nested schema`, async () => {
    const result = await llm.generateObject({
      tier,
      prompt: 'Plan one short day in Rome starting on 2027-05-03.',
      schema: Day,
      maxRepairs: 1,
      signal: signal(),
    });
    expect(!warnings.some((line) => line.includes('schema rejected')), 'the API refused the response schema');
    const stops = result.object.days.flatMap((day) => day.stops).length;
    return `model=${result.model} stops=${stops}`;
  });
}

await check('fast: two-tool agent over two rounds', async () => {
  const called: string[] = [];
  const events: LlmAgentEvent[] = [];
  for await (const event of llm.runAgent({
    tier: 'fast',
    system: 'Answer with the help of the tools.',
    messages: [{ role: 'user', text: 'What is the weather in Rome? Look up the city id first.' }],
    tools: [
      {
        name: 'find_city',
        description: 'Get the id of a city by name.',
        parameters: z.object({ name: z.string().min(1) }),
        execute: () => {
          called.push('find_city');
          return Promise.resolve({ cityId: 'city-4711' });
        },
      },
      {
        name: 'get_weather',
        description: 'Get the weather for a city id from find_city.',
        parameters: z.object({ cityId: z.string() }),
        execute: () => {
          called.push('get_weather');
          return Promise.resolve({ condition: 'sunny', celsius: 24 });
        },
      },
    ],
    maxSteps: 5,
    signal: signal(),
  })) {
    events.push(event);
  }
  const finish = events.at(-1);
  expect(finish?.type === 'finish', 'the loop did not finish');
  const both = called.includes('find_city') && called.includes('get_weather');
  expect(both, `tools called: ${called.join() || 'none'}`);
  expect(/24|sunny/i.test(finish.text), 'the answer does not use the tool result');
  return `model=${finish.model} steps=${finish.steps}`;
});

await check('fast: agent tool with the trip-change schema', async () => {
  let ops = 0;
  for await (const event of llm.runAgent({
    tier: 'fast',
    messages: [{ role: 'user', text: 'Remove the activity with id a1 from my trip. Use the tool.' }],
    tools: [
      {
        name: 'propose_changes',
        description: 'Propose edits to the trip.',
        parameters: z.object({ summary: z.string(), ops: z.array(ItineraryOpSchema).min(1).max(5) }),
        execute: (args: { ops: unknown[] }) => {
          ops = args.ops.length;
          return Promise.resolve({ proposed: true });
        },
      },
    ],
    maxSteps: 3,
    signal: signal(),
  })) {
    if (event.type === 'tool-result' && event.error) throw new Error(event.error);
  }
  expect(!warnings.some((line) => line.includes('schema rejected')), 'the API refused the tool schema');
  expect(ops > 0, 'the tool was not called');
  return `ops=${ops}`;
});

await check(
  'fast: Search grounding',
  async () => {
    const result = await llm.generateText({
      tier: 'fast',
      prompt: 'What are the current opening hours of the Colosseum?',
      grounding: { googleSearch: true },
      signal: signal(),
    });
    expect(result.sources.length > 0, 'no sources came back');
    const entry = result.searchEntryPointHtml ? 'yes' : 'no';
    return `model=${result.model} sources=${result.sources.length} searchEntryPoint=${entry}`;
  },
  ['grounding_unavailable'],
);

await check(
  'smart: structured output with Search',
  async () => {
    const result = await llm.generateObject({
      tier: 'smart',
      prompt: 'Which museum in Rome holds the Borghese collection?',
      schema: z.object({ museum: z.string() }),
      grounding: { googleSearch: true },
      signal: signal(),
    });
    return `model=${result.model} museum=${result.object.museum}`;
  },
  ['grounding_unavailable'],
);

if (env.geminiMapsGrounding) {
  await check(
    'fast: Maps grounding',
    async () => {
      const result = await llm.generateText({
        tier: 'fast',
        prompt: 'Where can I get good gelato near the Pantheon?',
        grounding: { googleMaps: { near: { lat: 41.8986, lng: 12.4769 } } },
        signal: signal(),
      });
      expect(result.places.length > 0, 'no places came back');
      return `model=${result.model} places=${result.places.length}`;
    },
    ['grounding_unavailable'],
  );
}

say();
say(failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
