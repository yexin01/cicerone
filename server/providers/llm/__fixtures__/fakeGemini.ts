/**
 * A fake `GoogleGenAI` for tests: scripted replies, recorded requests. Responses are real
 * `GenerateContentResponse` instances and errors real `ApiError`s whose message is the JSON error body,
 * exactly as the SDK builds them.
 */
import {
  ApiError,
  FinishReason,
  GenerateContentResponse,
  type Candidate,
  type Content,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type Model,
  type Part,
} from '@google/genai';
import { createMemoryCache } from '../../../lib/cache.ts';
import { createHttp } from '../../../lib/http.ts';
import { createLogger } from '../../../lib/logger.ts';
import { testEnv } from '../../../testing.ts';
import type { Env, LlmProvider } from '../../../types.ts';
import type { ProviderContext } from '../../context.ts';
import { createGeminiProvider, type GeminiClientLike } from '../gemini.ts';

/* Replies --------------------------------------------------------------------------------------- */

export type ReplyExtra = Omit<Candidate, 'content'> & {
  usage?: GenerateContentResponse['usageMetadata'];
  promptFeedback?: GenerateContentResponse['promptFeedback'];
};

export function reply(parts: Part[], extra: ReplyExtra = {}): GenerateContentResponse {
  const { usage, promptFeedback, ...candidate } = extra;
  return Object.assign(new GenerateContentResponse(), {
    candidates: [{ content: { role: 'model', parts }, finishReason: FinishReason.STOP, ...candidate }],
    ...(usage ? { usageMetadata: usage } : {}),
    ...(promptFeedback ? { promptFeedback } : {}),
  });
}

/** A stream chunk that does not end the turn. */
export const chunk = (parts: Part[], extra: ReplyExtra = {}) =>
  reply(parts, { finishReason: undefined, ...extra });

export const textReply = (text: string, extra: ReplyExtra = {}) => reply([{ text }], extra);

export function callPart(name: string, args: Record<string, unknown>, id?: string, signature?: string): Part {
  return {
    functionCall: { name, args, ...(id ? { id } : {}) },
    ...(signature ? { thoughtSignature: signature } : {}),
  };
}

/* Errors ---------------------------------------------------------------------------------------- */

const STATUS_NAMES: Record<number, string> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  503: 'UNAVAILABLE',
  504: 'DEADLINE_EXCEEDED',
};

export function apiError(
  status: number,
  message = 'Something failed.',
  details: Record<string, unknown>[] = [],
): ApiError {
  return new ApiError({
    status,
    message: JSON.stringify({
      error: { code: status, message, status: STATUS_NAMES[status] ?? 'UNKNOWN', details },
    }),
  });
}

/**
 * The same error as the SDK reports it for a streaming call: the API answers without a JSON content type,
 * so the whole body arrives as the text of a second envelope.
 */
export function streamApiError(
  status: number,
  message?: string,
  details?: Record<string, unknown>[],
): ApiError {
  const body = JSON.stringify(JSON.parse(apiError(status, message, details).message), null, 2);
  return new ApiError({
    status,
    message: JSON.stringify({ error: { message: `${body}\n`, code: status, status: 'Bad Request' } }),
  });
}

export const quotaFailure = (quotaValue: string, quotaId: string) => ({
  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
  violations: [
    {
      quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
      quotaId,
      quotaValue,
    },
  ],
});
export const retryInfo = (retryDelay: string) => ({
  '@type': 'type.googleapis.com/google.rpc.RetryInfo',
  retryDelay,
});
export const errorInfo = (reason: string) => ({
  '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
  reason,
  domain: 'googleapis.com',
});

export const notFound = (model: string) =>
  apiError(404, `models/${model} is not found for API version v1, or is not supported for generateContent.`);
export const zeroQuota = () =>
  apiError(429, 'You exceeded your current quota. Quota exceeded for metric: x, limit: 0', [
    quotaFailure('0', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'),
  ]);

/* The client ------------------------------------------------------------------------------------ */

export interface Recorded {
  model: string;
  stream: boolean;
  contents: Content[];
  config: GenerateContentConfig;
  signal?: AbortSignal;
}

/** One response, a stream of chunks, an error, or a stream the test drives itself. */
export type Outcome =
  | GenerateContentResponse
  | GenerateContentResponse[]
  | Error
  | AsyncIterable<GenerateContentResponse>
  | 'hang';
export type Handler = (request: Recorded) => Outcome | Promise<Outcome>;

/** Answers calls with the given outcomes in order. */
export function script(...outcomes: (Outcome | Handler)[]): Handler {
  let next = 0;
  return (request) => {
    const outcome = outcomes[next++];
    if (outcome === undefined) return new Error(`Unscripted call to ${request.model}`);
    return typeof outcome === 'function' ? outcome(request) : outcome;
  };
}

async function* iterate(chunks: (GenerateContentResponse | Error)[]) {
  for (const item of chunks) {
    await Promise.resolve();
    if (item instanceof Error) throw item;
    yield item;
  }
}

/** A stream that fails after the given chunks. */
export const failingStream = (chunks: GenerateContentResponse[], error: Error) => iterate([...chunks, error]);

export function createFakeGemini(handler: Handler, listed: string[] | Error = []) {
  const requests: Recorded[] = [];
  let listCalls = 0;

  const run = async (params: GenerateContentParameters, stream: boolean): Promise<Outcome> => {
    const { abortSignal, ...config } = params.config ?? {};
    const request: Recorded = {
      model: params.model,
      stream,
      // a snapshot, so that later changes to the history do not rewrite what was sent
      contents: structuredClone(params.contents as Content[]),
      config: structuredClone(config),
      signal: abortSignal,
    };
    requests.push(request);
    const outcome = await handler(request);
    if (outcome instanceof Error) throw outcome;
    // never settles, and ignores the signal: the provider must give up on its own
    if (outcome === 'hang') return new Promise<never>(() => {});
    return outcome;
  };

  const client: GeminiClientLike = {
    models: {
      async generateContent(params) {
        const outcome = await run(params, false);
        if (outcome instanceof GenerateContentResponse) return outcome;
        throw new Error('Scripted a stream for a unary call');
      },
      async generateContentStream(params) {
        const outcome = await run(params, true);
        if (Array.isArray(outcome)) return iterate(outcome);
        if (outcome instanceof GenerateContentResponse) return iterate([outcome]);
        return outcome as AsyncIterable<GenerateContentResponse>;
      },
      list() {
        listCalls++;
        if (listed instanceof Error) return Promise.reject(listed);
        const models: Model[] = listed.map((id) => ({
          name: `models/${id}`,
          supportedActions: ['generateContent', 'countTokens'],
        }));
        return Promise.resolve(
          (async function* () {
            yield* await Promise.resolve(models);
          })(),
        );
      },
    },
  };

  return {
    client,
    requests,
    models: () => requests.map((r) => r.model),
    listCalls: () => listCalls,
  };
}

/* The provider under test ----------------------------------------------------------------------- */

export function testContext(env: Partial<Env> = {}) {
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
  const ctx: ProviderContext = {
    env: testEnv({ mock: false, geminiApiKey: 'test-gemini-key', ...env }),
    cache: createMemoryCache(),
    logger,
    http: createHttp({ userAgent: 'test', logger }),
    now: () => new Date(),
  };
  const logs = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { ctx, lines, logs };
}

export function setup(handler: Handler, opts: { env?: Partial<Env>; listed?: string[] | Error } = {}) {
  const fake = createFakeGemini(handler, opts.listed);
  const context = testContext(opts.env);
  const llm = createGeminiProvider(context.ctx, { client: fake.client, retryBaseMs: 1 }) as LlmProvider;
  return { llm, ...fake, ...context };
}

export async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const event of events) all.push(event);
  return all;
}
