/**
 * `LlmProvider` on the Gemini Developer API (`generateContentStream`).
 *
 * Model choice, retries and timeouts live in `turn.ts`, the tool loop in `agent.ts`. This file maps
 * each provider method onto model turns and writes one log line per call, without prompts or outputs.
 */
import { z } from 'zod';
import { FinishReason, type Content } from '@google/genai';
import {
  LlmError,
  type LlmBaseRequest,
  type LlmObjectRequest,
  type LlmObjectResult,
  type LlmProvider,
  type LlmStreamEvent,
  type LlmTextResult,
  type LlmTier,
} from '../../types.ts';
import { clip } from '../../lib/prompt.ts';
import type { ProviderContext } from '../context.ts';
import { agentLoop } from './agent.ts';
import { createGenAiClient, type GeminiClientLike } from './client.ts';
import { classify, Failure, requestedTools, toLlmError } from './errors.ts';
import { parseJsonReply } from './json.ts';
import { createModelSelector, supportsStructuredGrounding } from './models.ts';
import { assertMedia, baseConfig, groundingTools, historyFor, toContents, type Said } from './request.ts';
import { toGeminiSchema, type JsonSchema } from './schema.ts';
import { createTurnRunner, patienceFor, type CallStats, type CompletedTurn, type TurnSpec } from './turn.ts';

export type { GeminiClientLike };

const MAX_PROBLEM_CHARS = 4000;

async function drain<T>(turn: AsyncGenerator<unknown, T>): Promise<T> {
  let next = await turn.next();
  while (!next.done) next = await turn.next();
  return next.value;
}

function textResult(turn: CompletedTurn, stats: CallStats): LlmTextResult {
  const { text, sources, searchQueries, searchEntryPointHtml, model } = turn;
  return {
    text,
    sources,
    ...(searchQueries ? { searchQueries } : {}),
    ...(searchEntryPointHtml ? { searchEntryPointHtml } : {}),
    model,
    usage: stats.usage,
  };
}

/** When a caller with a limit of its own stops waiting. */
const dueAt = ({ budgetMs }: LlmBaseRequest) => (budgetMs === undefined ? undefined : Date.now() + budgetMs);

/** Whether it was a time limit that ended a request, and not somebody who left. */
function isTimeLimit(reason: unknown): boolean {
  const { name, code } = (reason ?? {}) as { name?: string; code?: string };
  return name === 'TimeoutError' || code === 'timeout';
}

const schemaAsText = (schema: JsonSchema) =>
  `Reply with a single JSON object that matches this JSON Schema, and nothing else:\n${JSON.stringify(schema)}`;

type Checked<T> = { ok: true; value: T } | { ok: false; problem: string; issues: string[] };

async function check<T>(text: string, schema: z.ZodType<T>): Promise<Checked<T>> {
  const parsed = parseJsonReply(text);
  if (!parsed.ok) return { ok: false, problem: 'The reply was not valid JSON.', issues: ['not_json'] };
  const result = await schema.safeParseAsync(parsed.value);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    problem: z.prettifyError(result.error),
    // paths and codes only: the values are the traveler's content and stay out of the log
    issues: result.error.issues
      .slice(0, 8)
      .map((issue) => `${clip(issue.path.join('.'), 80)}: ${issue.code}`),
  };
}

function repairMessage(problem: string, cutOff: boolean): Content {
  const text = cutOff
    ? 'Your previous reply was cut off before the JSON was complete. Reply again with a shorter but complete JSON object.'
    : `Your previous reply did not match the required format:\n${clip(problem, MAX_PROBLEM_CHARS)}\nReply again with only the corrected JSON object.`;
  return { role: 'user', parts: [{ text }] };
}

export function createGeminiProvider(
  ctx: ProviderContext,
  opts: { client?: GeminiClientLike; retryBaseMs?: number } = {},
): LlmProvider | null {
  const { env, cache, logger, now } = ctx;
  if (!env.geminiApiKey) return null;
  const apiKey: string = env.geminiApiKey;

  let created = opts.client;
  const client = () => (created ??= createGenAiClient(apiKey));
  const selector = createModelSelector({ env, client, cache, logger, now });
  const runTurn = createTurnRunner({ client, selector, cache, logger, retryBaseMs: opts.retryBaseMs });
  /** Which models refused a schema once. It goes to them in the system instruction from then on. */
  const refusers = new WeakMap<z.ZodType, Set<string>>();

  /** Collects what happened in one call and writes it out as one line. */
  function track(op: string, req: { tier: LlmTier; purpose?: string; signal?: AbortSignal }) {
    const stats: CallStats = { asked: {}, steps: 0, retries: 0 };
    const started = Date.now();
    // stays like this when the caller stops reading a stream
    let outcome = 'cancelled';
    let status: number | undefined;
    return {
      stats,
      succeeded() {
        outcome = 'ok';
      },
      failed(err: unknown): LlmError {
        if (!(err instanceof LlmError)) stats.detail = classify(err).detail ?? stats.detail;
        const error = toLlmError(err);
        outcome = error.code;
        status = error.status;
        return error;
      },
      write() {
        if (outcome === 'aborted' && isTimeLimit(req.signal?.reason)) outcome = 'timeout';
        const bad = !['ok', 'cancelled', 'aborted'].includes(outcome);
        logger[bad ? 'warn' : 'info']('llm call', {
          provider: 'gemini',
          op,
          purpose: req.purpose,
          tier: req.tier,
          model: stats.model,
          asked: stats.asked,
          outcome,
          status,
          ms: Date.now() - started,
          firstWordMs: stats.firstWordMs,
          steps: stats.steps,
          retries: stats.retries,
          ...stats.usage,
          ...(bad && stats.detail ? { detail: stats.detail.replaceAll(apiKey, '[redacted]') } : {}),
        });
      },
    };
  }

  function assertAllowed({ grounding }: LlmBaseRequest): void {
    if (grounding?.googleSearch && !env.geminiSearchGrounding) {
      throw new LlmError('grounding_unavailable', 'Google Search grounding is switched off on this server.');
    }
  }

  function textSpec(req: LlmBaseRequest, stats: CallStats, streamed: boolean): TurnSpec {
    assertAllowed(req);
    const contents = toContents(req);
    const { tools, toolConfig } = groundingTools(req);
    return {
      tier: req.tier,
      signal: req.signal,
      streamed,
      patienceMs: patienceFor(req),
      dueAt: dueAt(req),
      stats,
      traits: {
        grounding: requestedTools(req.grounding),
        media: Boolean(req.media?.length),
        schema: false,
      },
      request: (model) => {
        assertMedia(req, model);
        return {
          contents,
          config: {
            ...baseConfig(req, model),
            ...(tools.length > 0 ? { tools } : {}),
            ...(toolConfig ? { toolConfig } : {}),
          },
        };
      },
    };
  }

  async function object<T>(req: LlmObjectRequest<T>, stats: CallStats): Promise<LlmObjectResult<T>> {
    assertAllowed(req);
    const schema = toGeminiSchema(req.schema);
    const { tools, toolConfig } = groundingTools(req);
    const said: Said[] = toContents(req).map((content) => ({ content }));
    const refusedBy = refusers.get(req.schema) ?? new Set<string>();
    /** Whether nobody gets the schema as such any more, as somebody refused it just now. */
    let inWords = false;
    let refuser: string | undefined;
    let model: string | undefined;
    let repairs = 0;
    // one limit for the whole call, a repair included
    const due = dueAt(req);

    for (;;) {
      let turn: CompletedTurn;
      try {
        turn = await drain(
          runTurn({
            tier: req.tier,
            signal: req.signal,
            streamed: false,
            patienceMs: patienceFor(req),
            dueAt: due,
            model,
            stats,
            traits: {
              grounding: requestedTools(req.grounding),
              media: Boolean(req.media?.length),
              schema: !inWords,
            },
            request: (candidate) => {
              assertMedia(req, candidate);
              if (tools.length > 0 && !supportsStructuredGrounding(candidate)) {
                throw new LlmError(
                  'unsupported',
                  'This model cannot combine grounding with structured output.',
                );
              }
              const isNative = !inWords && !refusedBy.has(candidate);
              const system = [req.system, isNative ? '' : schemaAsText(schema)].filter(Boolean).join('\n\n');
              return {
                contents: historyFor(candidate, said),
                config: {
                  ...baseConfig({ ...req, system }, candidate, tools.length > 0),
                  responseMimeType: 'application/json',
                  ...(isNative ? { responseJsonSchema: schema } : {}),
                  ...(tools.length > 0 ? { tools } : {}),
                  ...(toolConfig ? { toolConfig } : {}),
                },
              };
            },
          }),
        );
      } catch (err) {
        if (!(err instanceof Failure && err.kind === 'schema_rejected' && !inWords)) throw err;
        logger.warn('gemini: response schema rejected, sending it as text', { purpose: req.purpose });
        inWords = true;
        // the one that was heard last
        refuser = stats.model;
        continue;
      }

      model = turn.model;
      // only now is it clear that the schema was what the API refused
      if (refuser) refusers.set(req.schema, refusedBy.add(refuser));
      const checked = await check(turn.text, req.schema);
      if (checked.ok) {
        const { text, ...rest } = textResult(turn, stats);
        return { ...rest, object: checked.value, rawText: text };
      }
      logger.warn('gemini: reply did not match the schema', {
        purpose: req.purpose,
        model,
        finishReason: turn.finishReason,
        issues: checked.issues,
      });
      if (repairs >= (req.maxRepairs ?? 1)) {
        throw new LlmError('invalid_output', 'The AI model did not return data in the expected format.');
      }
      repairs++;
      said.push(
        { content: { role: 'model', parts: turn.parts }, by: model },
        { content: repairMessage(checked.problem, turn.finishReason === FinishReason.MAX_TOKENS) },
      );
    }
  }

  return {
    id: 'gemini',

    async generateText(req) {
      const call = track('generateText', req);
      try {
        const turn = await drain(runTurn(textSpec(req, call.stats, false)));
        call.succeeded();
        return textResult(turn, call.stats);
      } catch (err) {
        throw call.failed(err);
      } finally {
        call.write();
      }
    },

    async generateObject<T>(req: LlmObjectRequest<T>) {
      const call = track('generateObject', req);
      try {
        const result = await object(req, call.stats);
        call.succeeded();
        return result;
      } catch (err) {
        throw call.failed(err);
      } finally {
        call.write();
      }
    },

    async *streamText(req): AsyncIterable<LlmStreamEvent> {
      const call = track('streamText', req);
      try {
        const turn = yield* runTurn(textSpec(req, call.stats, true));
        call.succeeded();
        yield { type: 'finish', result: textResult(turn, call.stats) };
      } catch (err) {
        throw call.failed(err);
      } finally {
        call.write();
      }
    },

    async *runAgent(req) {
      const call = track('runAgent', req);
      try {
        for await (const event of agentLoop(req, { runTurn, logger, stats: call.stats })) {
          if (event.type === 'finish') call.succeeded();
          yield event;
        }
      } catch (err) {
        throw call.failed(err);
      } finally {
        call.write();
      }
    },

    async describe() {
      const [smart, fast] = await Promise.all([selector.resolve('smart'), selector.resolve('fast')]);
      return { smart, fast };
    },
  };
}
