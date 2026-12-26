/**
 * The function-calling loop. Tool results are untrusted data: they only ever travel back to the model
 * as function responses and never touch the system instruction.
 */
import {
  FunctionCallingConfigMode,
  type FunctionCall,
  type FunctionDeclaration,
  type Part,
} from '@google/genai';
import { z } from 'zod';
import { anySignal } from '../../lib/abort.ts';
import { AppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import {
  LlmError,
  type LlmAgentEvent,
  type LlmAgentRequest,
  type LlmToolDef,
  type Logger,
} from '../../types.ts';
import { raceAbort } from './calls.ts';
import { Failure } from './errors.ts';
import { assertMedia, baseConfig, historyFor, toContents, type Said } from './request.ts';
import { toGeminiSchema, type JsonSchema } from './schema.ts';
import { patienceFor, TIMEOUT_MS, type CallStats, type CompletedTurn, type TurnRunner } from './turn.ts';

const DEFAULT_MAX_STEPS = 8;
const MAX_CALLS_PER_TURN = 16;
const MAX_RESULT_CHARS = 12_000;
const MAX_ARGUMENT_ERROR_CHARS = 2000;
const TOOL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTool = LlmToolDef<any>;

interface Outcome {
  result?: unknown;
  error?: string;
  /** What the model is told. */
  response: Record<string, unknown>;
}

function declare(tool: AnyTool, asText: boolean): FunctionDeclaration {
  const schema = toGeminiSchema(tool.parameters as z.ZodType);
  const properties = Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>);
  const base = { name: tool.name, description: tool.description };
  if (properties.length === 0) return base;
  if (!asText) return { ...base, parametersJsonSchema: schema };
  // the API refused the full schema: declare the outline and spell the rest out in words
  return {
    ...base,
    description: `${tool.description}\nArguments as JSON Schema: ${JSON.stringify(schema)}`,
    parametersJsonSchema: {
      type: 'object',
      properties: Object.fromEntries(
        properties.map(([name, value]) => [name, typeof value.type === 'string' ? { type: value.type } : {}]),
      ),
      required: schema.required,
    },
  };
}

function toolMap(tools: AnyTool[]): Map<string, AnyTool> {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  if (map.size !== tools.length || tools.some((tool) => !TOOL_NAME.test(tool.name))) {
    throw new LlmError('unsupported', 'Tool names must be unique identifiers of at most 63 characters.');
  }
  return map;
}

const failed = (error: string): Outcome => ({ error, response: { error } });

/** JSON round trip first: that is what the model will see, and it must not throw later. */
function succeeded(result: unknown): Outcome {
  const json = (JSON.stringify(result) as string | undefined) ?? 'null';
  const response =
    json.length <= MAX_RESULT_CHARS
      ? { output: JSON.parse(json) as unknown }
      : { output: clip(json, MAX_RESULT_CHARS), truncated: true };
  return { result, response };
}

function createExecutor(req: LlmAgentRequest, logger: Logger, stop: AbortSignal) {
  const tools = toolMap(req.tools);
  const timeoutMs = TIMEOUT_MS[req.tier];

  return async (call: FunctionCall, index: number): Promise<Outcome> => {
    const name = call.name ?? '';
    const tool = tools.get(name);
    if (!tool) return failed(`There is no tool named "${clip(name, 80)}".`);
    if (index >= MAX_CALLS_PER_TURN) return failed('Too many tool calls at once. Call fewer tools.');
    // a tool may act on the world: never start one for a caller that has left
    if (req.signal?.aborted) throw new Failure('aborted');

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = anySignal([stop, timeout.signal, req.signal]);
    try {
      const run = async () => {
        const parsed = await (tool.parameters as z.ZodType).safeParseAsync(call.args ?? {});
        if (!parsed.success) {
          const problem = clip(z.prettifyError(parsed.error), MAX_ARGUMENT_ERROR_CHARS);
          return failed(`Invalid arguments: ${problem}`);
        }
        return succeeded(await tool.execute(parsed.data, { signal }));
      };
      return await raceAbort(run(), signal);
    } catch (err) {
      if (req.signal?.aborted) throw new Failure('aborted');
      if (timeout.signal.aborted) return failed('The tool took too long to answer.');
      logger.error('gemini: a tool failed', { tool: name, purpose: req.purpose, error: err });
      // an `AppError` message is written to be shown; anything else could hold internals
      return failed(err instanceof AppError ? err.message : 'The tool failed.');
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function* agentLoop(
  req: LlmAgentRequest,
  deps: { runTurn: TurnRunner; logger: Logger; stats: CallStats },
): AsyncGenerator<LlmAgentEvent> {
  const { runTurn, logger, stats } = deps;
  const maxSteps = Math.max(1, Math.floor(req.maxSteps ?? DEFAULT_MAX_STEPS) || DEFAULT_MAX_STEPS);
  const said: Said[] = toContents({ messages: req.messages, media: req.media }).map((content) => ({
    content,
  }));
  const stop = new AbortController();
  const execute = createExecutor(req, logger, stop.signal);
  const afterwards = new Map(req.tools.map((tool) => [tool.name, tool.afterAnswer]));
  let schemaAsText = false;
  let declarations = req.tools.map((tool) => declare(tool, schemaAsText));
  let model: string | undefined;
  /** Whether the answer has been given, and the model only learns what came of calls that go with it. */
  let isAnswered = false;
  const dueAt = req.budgetMs === undefined ? undefined : Date.now() + req.budgetMs;

  const finish = (text: string, stopReason: 'complete' | 'max-steps'): LlmAgentEvent => ({
    type: 'finish',
    text,
    steps: stats.steps,
    stopReason,
    model: model ?? '',
    usage: stats.usage,
  });

  try {
    for (let step = 1; ; step++) {
      const last = step >= maxSteps;
      // the last turn may not call tools, so the traveler gets an answer (with one step, tools still run)
      const wrapUp = last && step > 1 && declarations.length > 0;
      let turn: CompletedTurn;
      try {
        turn = yield* runTurn({
          tier: req.tier,
          signal: req.signal,
          streamed: true,
          patienceMs: patienceFor(req),
          dueAt,
          model,
          mayBeEmpty: isAnswered,
          traits: {
            grounding: [],
            media: Boolean(req.media?.length),
            schema: declarations.length > 0 && !schemaAsText,
          },
          stats,
          request: (candidate) => {
            assertMedia(req, candidate);
            return {
              contents: historyFor(candidate, said),
              config: {
                ...baseConfig(req, candidate),
                ...(declarations.length > 0 ? { tools: [{ functionDeclarations: declarations }] } : {}),
                ...(wrapUp
                  ? { toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.NONE } } }
                  : {}),
              },
            };
          },
        });
      } catch (err) {
        if (!(err instanceof Failure)) throw err;
        if (err.kind === 'schema_rejected' && !schemaAsText) {
          logger.warn('gemini: tool schema rejected, sending it as text', { purpose: req.purpose });
          schemaAsText = true;
          declarations = req.tools.map((tool) => declare(tool, schemaAsText));
          step--;
          continue;
        }
        // the model reached for a tool although none may be called any more: stop here
        if (wrapUp && (err.kind === 'bad_reply' || err.kind === 'empty')) {
          yield finish('', 'max-steps');
          return;
        }
        throw err;
      }

      model = turn.model;
      if (turn.calls.length === 0 || wrapUp) {
        yield finish(turn.text, wrapUp ? 'max-steps' : 'complete');
        return;
      }
      said.push({ content: { role: 'model', parts: turn.parts }, by: model });

      const calls = turn.calls.map((call, index) => ({ call, id: call.id ?? `call-${step}-${index + 1}` }));
      for (const { call, id } of calls) {
        yield { type: 'tool-call', id, name: call.name ?? '', args: call.args ?? {} };
      }

      const started = Date.now();
      const running = new Map(
        calls.map(({ call }, index) => [
          index,
          execute(call, index).then((outcome) => ({ index, outcome, durationMs: Date.now() - started })),
        ]),
      );
      const responses = new Array<Part>(calls.length);
      while (running.size > 0) {
        const { index, outcome, durationMs } = await Promise.race(running.values());
        running.delete(index);
        const { call, id } = calls[index]!;
        responses[index] = {
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: outcome.response,
          },
        };
        const { result, error } = outcome;
        yield {
          type: 'tool-result',
          id,
          name: call.name ?? '',
          ...(error === undefined ? { result } : { error }),
          durationMs,
        };
      }
      said.push({ content: { role: 'user', parts: responses } });

      const roles = calls.map(({ call }) => afterwards.get(call.name ?? ''));
      isAnswered = (isAnswered || turn.text.trim() !== '') && roles.every((role) => role !== undefined);
      const isOver = isAnswered && roles.every((role) => role === 'end');
      if (last || isOver) {
        if (req.signal?.aborted) throw new Failure('aborted');
        yield finish(turn.text, isOver ? 'complete' : 'max-steps');
        return;
      }
    }
  } finally {
    // tools still running after an abort or an abandoned stream are told to stop
    stop.abort();
  }
}
