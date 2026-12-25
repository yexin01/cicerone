/**
 * Deterministic offline LLM for demo mode and tests.
 *
 * Behaviour is routed on `purpose`: each agent folder registers handlers for its own purposes. A
 * `generateObject` call without a handler gets the smallest object that satisfies its schema.
 */
import { z } from 'zod';
import {
  LlmError,
  type LlmAgentEvent,
  type LlmAgentRequest,
  type LlmBaseRequest,
  type LlmGrounding,
  type LlmMessage,
  type LlmObjectRequest,
  type LlmObjectResult,
  type LlmProvider,
  type LlmStreamEvent,
  type LlmTextResult,
  type LlmTier,
  type LlmToolDef,
} from '../../types.ts';

export interface MockLlmContext {
  purpose: string;
  tier: LlmTier;
  system?: string;
  prompt?: string;
  messages: LlmMessage[];
  lastUserText: string;
  schemaName?: string;
  grounding?: LlmGrounding;
}

export type MockObjectHandler = (ctx: MockLlmContext) => unknown;
export type MockTextHandler = (
  ctx: MockLlmContext,
) => string | Partial<LlmTextResult> | Promise<string | Partial<LlmTextResult>>;
/** Yields text deltas. `api.call` runs one of the request's tools, like a model's function call. */
export type MockAgentHandler = (
  ctx: MockLlmContext & { tools: LlmToolDef<any>[] }, // eslint-disable-line @typescript-eslint/no-explicit-any
  api: { call(name: string, args: unknown): Promise<unknown> },
) => AsyncIterable<string>;

export interface MockHandlers {
  object?: Record<string, MockObjectHandler>;
  text?: Record<string, MockTextHandler>;
  agent?: Record<string, MockAgentHandler>;
}

/** Combines the handlers of several modules; a purpose claimed by two of them is a startup error. */
export function mergeMockHandlers(...parts: MockHandlers[]): MockHandlers {
  const merged = { object: {}, text: {}, agent: {} } satisfies MockHandlers;
  const owners = new Map<string, number>();
  parts.forEach((part, index) => {
    for (const kind of ['object', 'text', 'agent'] as const) {
      for (const [purpose, handler] of Object.entries<unknown>(part[kind] ?? {})) {
        if ((owners.get(purpose) ?? index) !== index) {
          throw new Error(`Duplicate mock handler for purpose "${purpose}"`);
        }
        owners.set(purpose, index);
        Object.assign(merged[kind], { [purpose]: handler });
      }
    }
  });
  return merged;
}

/* Minimal values for a JSON schema -------------------------------------------------------------- */

type Node = Record<string, unknown>;

const FORMATS: Record<string, string> = {
  date: '2027-03-01',
  'date-time': '2027-03-01T09:00:00Z',
  time: '09:00:00',
  uri: 'https://example.com/',
  email: 'demo@example.com',
  uuid: '00000000-0000-4000-8000-000000000000',
};
const PATTERN_CANDIDATES = [
  '2027-03-01',
  '09:00',
  '2027-03-01T09:00:00Z',
  'mock',
  'a',
  'A',
  '1',
  'XX',
  'EUR',
];

function sampleString(node: Node): string {
  let value = typeof node.format === 'string' ? FORMATS[node.format] : undefined;
  if (value === undefined && typeof node.pattern === 'string') {
    const pattern = new RegExp(node.pattern);
    value = PATTERN_CANDIDATES.find((candidate) => pattern.test(candidate));
  }
  value = (value ?? 'mock').padEnd(Number(node.minLength ?? 0), 'x');
  return typeof node.maxLength === 'number' ? value.slice(0, node.maxLength) : value;
}

function sampleNumber(node: Node, integer: boolean): number {
  const low =
    typeof node.exclusiveMinimum === 'number'
      ? node.exclusiveMinimum + 1
      : Number(node.minimum ?? Number.NEGATIVE_INFINITY);
  const high =
    typeof node.exclusiveMaximum === 'number'
      ? node.exclusiveMaximum - 1
      : Number(node.maximum ?? Number.POSITIVE_INFINITY);
  const value = Math.min(Math.max(0, low), high);
  return integer ? Math.ceil(value) : value;
}

function sample(node: unknown, root: Node, depth: number): unknown {
  if (depth > 16 || typeof node !== 'object' || node === null) return null;
  const s = node as Node;
  if (typeof s.$ref === 'string') {
    const target = s.$ref
      .split('/')
      .slice(1)
      .reduce<unknown>((at, key) => (at as Node | undefined)?.[key], root);
    return sample(target, root, depth + 1);
  }
  if ('const' in s) return s.const;
  if ('default' in s) return s.default;
  if (Array.isArray(s.enum)) return s.enum[0] as unknown;
  const union = s.anyOf ?? s.oneOf;
  if (Array.isArray(union)) return sample(union[0], root, depth + 1);
  if (Array.isArray(s.allOf)) {
    return Object.assign({}, ...s.allOf.map((part) => sample(part, root, depth + 1) as Node)) as Node;
  }
  const type = Array.isArray(s.type) ? (s.type as string[]).find((t) => t !== 'null') : s.type;
  switch (type) {
    case 'object': {
      const properties = (s.properties ?? {}) as Node;
      const required = (s.required ?? []) as string[];
      return Object.fromEntries(required.map((key) => [key, sample(properties[key], root, depth + 1)]));
    }
    case 'array': {
      if (Array.isArray(s.prefixItems)) return s.prefixItems.map((item) => sample(item, root, depth + 1));
      return Array.from({ length: Number(s.minItems ?? 0) }, () => sample(s.items, root, depth + 1));
    }
    case 'string':
      return sampleString(s);
    case 'integer':
    case 'number':
      return sampleNumber(s, type === 'integer');
    case 'boolean':
      return false;
    default:
      return null;
  }
}

function minimalValue(schema: z.ZodType): unknown {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Node;
  return sample(json, json, 0);
}

/* Provider -------------------------------------------------------------------------------------- */

const MODELS = { smart: 'mock-smart', fast: 'mock-fast' };

const DEMO_GROUNDING: Pick<LlmTextResult, 'sources' | 'searchQueries' | 'searchEntryPointHtml'> = {
  sources: [
    { title: 'Demo tourism board', url: 'https://example.com/tourism', domain: 'example.com', kind: 'web' },
    { title: 'Demo local news', url: 'https://example.org/news', domain: 'example.org', kind: 'web' },
  ],
  searchQueries: ['demo search'],
  searchEntryPointHtml:
    '<div style="font:14px sans-serif">Search suggestions (demo): ' +
    '<a href="https://example.com/search" target="_blank" rel="noopener">demo search</a></div>',
};

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LlmError('aborted', 'The request was aborted.');
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function contextOf(req: LlmBaseRequest, schemaName?: string): MockLlmContext {
  const messages: LlmMessage[] =
    req.messages ??
    (req.prompt === undefined ? [] : [{ role: 'user', text: req.prompt, images: req.images }]);
  return {
    purpose: req.purpose ?? '',
    tier: req.tier,
    system: req.system,
    prompt: req.prompt,
    messages,
    lastUserText: messages.findLast((m) => m.role === 'user')?.text ?? '',
    schemaName,
    grounding: req.grounding,
  };
}

function handlerFor<H>(handlers: Record<string, H> | undefined, purpose = ''): H | undefined {
  return handlers && Object.hasOwn(handlers, purpose) ? handlers[purpose] : undefined;
}

const defaultAgent: MockAgentHandler = async function* () {
  yield await Promise.resolve('This is a demo answer.');
};

async function runTool(
  tools: LlmToolDef<any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  name: string,
  args: unknown,
  signal: AbortSignal | undefined,
): Promise<{ result?: unknown; error?: string }> {
  try {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`Unknown tool "${name}"`);
    const parsed = await tool.parameters.safeParseAsync(args);
    if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
    return { result: await tool.execute(parsed.data as unknown, { signal }) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export function createMockLlm(handlers: MockHandlers, opts: { delayMs?: number } = {}): LlmProvider {
  const delayMs = opts.delayMs ?? 0;

  const step = async (signal: AbortSignal | undefined) => {
    assertNotAborted(signal);
    await pause(delayMs, signal);
    assertNotAborted(signal);
  };

  const textResult = async (req: LlmBaseRequest): Promise<LlmTextResult> => {
    const handler = handlerFor(handlers.text, req.purpose);
    const output = handler ? await handler(contextOf(req)) : 'This is a demo answer.';
    return {
      text: '',
      sources: [],
      places: [],
      model: MODELS[req.tier],
      ...(req.grounding?.googleSearch ? DEMO_GROUNDING : {}),
      ...(typeof output === 'string' ? { text: output } : output),
    };
  };

  return {
    id: 'mock',

    async generateText(req) {
      await step(req.signal);
      return textResult(req);
    },

    async generateObject<T>(req: LlmObjectRequest<T>): Promise<LlmObjectResult<T>> {
      await step(req.signal);
      const handler = handlerFor(handlers.object, req.purpose);
      const value = handler ? await handler(contextOf(req, req.schemaName)) : minimalValue(req.schema);
      assertNotAborted(req.signal);
      const parsed = await req.schema.safeParseAsync(value);
      if (!parsed.success) {
        const reason = handler
          ? `The mock handler for purpose "${req.purpose}" returned invalid data`
          : `No mock handler for purpose "${req.purpose}" and no valid default could be built`;
        throw new LlmError('invalid_output', `${reason}: ${z.prettifyError(parsed.error)}`);
      }
      return {
        object: parsed.data,
        rawText: JSON.stringify(value),
        sources: [],
        places: [],
        model: MODELS[req.tier],
      };
    },

    async *streamText(req): AsyncIterable<LlmStreamEvent> {
      await step(req.signal);
      const result = await textResult(req);
      for (const word of result.text.match(/\s*\S+\s*/g) ?? []) {
        await step(req.signal);
        yield { type: 'text-delta', text: word };
      }
      yield { type: 'finish', result };
    },

    async *runAgent(req: LlmAgentRequest): AsyncIterable<LlmAgentEvent> {
      assertNotAborted(req.signal);
      const maxSteps = Math.max(1, req.maxSteps ?? 8);

      // The handler and this generator take turns: a tool call parks the handler until we ran it.
      const calls: { name: string; args: unknown; resolve: (value: unknown) => void }[] = [];
      let wake: (() => void) | undefined;
      let ended = false;
      const api = {
        call: (name: string, args: unknown) =>
          new Promise<unknown>((resolve) => {
            if (ended) return resolve({ error: 'The agent loop has ended.' });
            calls.push({ name, args, resolve });
            wake?.();
          }),
      };
      const handler = handlerFor(handlers.agent, req.purpose) ?? defaultAgent;
      const iterator = handler({ ...contextOf(req), tools: req.tools }, api)[Symbol.asyncIterator]();

      let pending = iterator.next();
      let text = '';
      let toolTurns = 0;
      let stopReason: 'complete' | 'max-steps' | 'aborted' = 'complete';
      try {
        for (;;) {
          const requested = new Promise<'tool'>((resolve) => {
            if (calls.length > 0) resolve('tool');
            else wake = () => resolve('tool');
          });
          const next = await Promise.race([pending, requested]);
          if (next !== 'tool' && next.done) break;
          if (next !== 'tool') await pause(delayMs, req.signal);
          if (req.signal?.aborted) {
            stopReason = 'aborted';
            break;
          }
          if (next !== 'tool') {
            const delta = next.value;
            text += delta;
            yield { type: 'text-delta', text: delta };
            pending = iterator.next();
            continue;
          }

          const call = calls.shift();
          if (!call) continue;
          toolTurns++;
          text = '';
          const id = `call-${toolTurns}`;
          yield { type: 'tool-call', id, name: call.name, args: call.args };
          const started = Date.now();
          const outcome = await runTool(req.tools, call.name, call.args, req.signal);
          yield { type: 'tool-result', id, name: call.name, ...outcome, durationMs: Date.now() - started };
          call.resolve(outcome.error === undefined ? outcome.result : { error: outcome.error });
          if (toolTurns >= maxSteps) {
            stopReason = 'max-steps';
            break;
          }
        }
      } finally {
        ended = true;
        for (const call of calls.splice(0)) call.resolve({ error: 'The agent loop has ended.' });
        // not awaited: a handler parked on a promise of its own must not hang the loop
        void iterator.return?.()?.catch(() => {});
      }
      yield {
        type: 'finish',
        text,
        steps: stopReason === 'complete' ? toolTurns + 1 : toolTurns,
        stopReason,
        model: MODELS[req.tier],
      };
    },

    describe: () => Promise.resolve({ ...MODELS }),
  };
}
