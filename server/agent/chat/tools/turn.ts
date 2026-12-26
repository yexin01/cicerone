/**
 * One chat turn's tools and the guard rails around them: validated arguments, a budget so a looping
 * model stops, a time limit per call, bounded results, and failures that come back as `{ error }`
 * instead of ending the turn.
 */
import { z } from 'zod';
import type { ChatRequest, ChatStreamEvent } from '../../../../shared/api.ts';
import { anySignal } from '../../../lib/abort.ts';
import { abortedError, AppError, throwIfAborted, toAppError } from '../../../lib/errors.ts';
import { clip } from '../../../lib/prompt.ts';
import { LlmError, type AppDeps, type LlmProvider, type LlmToolDef } from '../../../types.ts';
import type { TurnFlags } from '../suggestions.ts';
import { HandleRegistry } from './handles.ts';

export type ChatEmit = (event: ChatStreamEvent) => void | Promise<void>;

export interface Turn {
  deps: AppDeps;
  llm: LlmProvider;
  req: ChatRequest;
  signal: AbortSignal;
  /** Places the model has been shown in this reply. */
  handles: HandleRegistry;
  flags: TurnFlags & { suggested: boolean };
}

export function createTurn(deps: AppDeps, llm: LlmProvider, req: ChatRequest, signal: AbortSignal): Turn {
  return {
    deps,
    llm,
    req,
    signal,
    handles: new HandleRegistry(),
    flags: { proposed: false, places: false, weather: false, web: false, suggested: false },
  };
}

export type ToolResult = Record<string, unknown>;

export interface ToolRun {
  /** Aborts when the traveler leaves or the call takes too long. */
  signal: AbortSignal;
  /** Does nothing once the call is over, so a late answer cannot reach the stream. */
  emit: ChatEmit;
}

export interface ChatTool {
  name: string;
  description: string;
  parameters: z.ZodType;
  /** Calls allowed in one reply. */
  maxCalls: number;
  /** See `LlmToolDef.afterAnswer`. */
  afterAnswer?: LlmToolDef['afterAnswer'];
  /** Finds something out, and so belongs to what a reply stops doing when the traveler has waited enough. */
  lookup: boolean;
  timeoutMs: number;
  /** What the traveler reads while the call runs. */
  label: (args: unknown) => string;
  run: (args: unknown, run: ToolRun) => Promise<ToolResult>;
  summarize: (result: ToolResult) => string | undefined;
}

export function defineTool<S extends z.ZodType>(def: {
  name: string;
  description: string;
  parameters: S;
  maxCalls: number;
  afterAnswer?: LlmToolDef['afterAnswer'];
  lookup: boolean;
  timeoutMs?: number;
  fallbackLabel: string;
  label?: (args: z.output<S>) => string;
  run: (args: z.output<S>, run: ToolRun) => Promise<ToolResult>;
  summarize?: (result: ToolResult) => string | undefined;
}): ChatTool {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    maxCalls: def.maxCalls,
    afterAnswer: def.afterAnswer,
    lookup: def.lookup,
    timeoutMs: def.timeoutMs ?? 15_000,
    label: (raw) => {
      const args = def.parameters.safeParse(raw);
      return args.success && def.label ? def.label(args.data) : def.fallbackLabel;
    },
    run: (args, run) => def.run(args as z.output<S>, run),
    summarize: def.summarize ?? (() => undefined),
  };
}

/** Look-ups allowed in one reply across all tools. */
export const MAX_LOOKUPS = 20;
/** How long a reply may go on looking things up: each round costs another turn of the model as well. */
export const LOOKUP_MS = 45_000;
export const MAX_RESULT_CHARS = 9_000;

function shrink(value: unknown, maxString: number, maxItems: number): unknown {
  if (typeof value === 'string') return clip(value, maxString);
  if (Array.isArray(value)) return value.slice(0, maxItems).map((item) => shrink(item, maxString, maxItems));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shrink(item, maxString, maxItems)]),
  );
}

/** Keeps a tool result small enough to send back to the model. */
export function capResult(result: ToolResult, maxChars = MAX_RESULT_CHARS): ToolResult {
  const size = (value: unknown) => JSON.stringify(value).length;
  if (size(result) <= maxChars) return result;
  for (const [maxString, maxItems] of [
    [2_000, 10],
    [500, 6],
  ] as const) {
    const smaller = shrink(result, maxString, maxItems) as ToolResult;
    if (size(smaller) <= maxChars) return smaller;
  }
  return { truncated: true, partial: clip(JSON.stringify(result), Math.floor(maxChars / 2)) };
}

/** Wording for the model. Upstream messages are never passed on: they can carry URLs or keys. */
function errorText(err: unknown): string {
  if (err instanceof AppError || err instanceof LlmError) return toAppError(err).message;
  return 'The tool failed. Carry on without it.';
}

async function runGuarded(
  turn: Turn,
  tool: ChatTool,
  args: unknown,
  emit: ChatEmit,
  callSignal: AbortSignal | undefined,
): Promise<ToolResult> {
  const timeout = new AbortController();
  const signal = anySignal([turn.signal, timeout.signal, callSignal]);
  throwIfAborted(signal);

  let open = true;
  const guardedEmit: ChatEmit = async (event) => {
    if (open && !signal.aborted) await emit(event);
  };
  // a provider that ignores its signal must not be able to hang the reply
  let stop = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(abortedError(signal.reason));
    signal.addEventListener('abort', stop, { once: true });
  });
  const timer = setTimeout(() => timeout.abort(), tool.timeoutMs);

  try {
    const work = tool.run(args, { signal, emit: guardedEmit });
    return capResult(await Promise.race([work, interrupted]));
  } catch (err) {
    if (turn.signal.aborted || callSignal?.aborted) throw abortedError(err);
    if (timeout.signal.aborted) {
      turn.deps.logger.warn('chat tool timed out', { tool: tool.name });
      return { error: 'That took too long, so it was abandoned. Do without it.', cutShort: 'Took too long' };
    }
    turn.deps.logger.warn('chat tool failed', {
      tool: tool.name,
      error: err instanceof Error ? err.name : typeof err,
    });
    return { error: errorText(err) };
  } finally {
    open = false;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** The tools as the LLM provider runs them. Call once per turn: the budget lives in the closure. */
export function toLlmTools(turn: Turn, tools: ChatTool[], emit: ChatEmit): LlmToolDef[] {
  const calls = new Map<string, number>();
  const made = new Map<string, Promise<ToolResult>>();
  let lookups = 0;
  // from the first one on: what the model took to begin is no reason to answer without looking
  let lookingSince = Infinity;

  /** The answer to a call once the reply has done enough of its kind. */
  const refuse = (tool: ChatTool): ToolResult | undefined => {
    const isLate = tool.lookup && Date.now() - lookingSince > LOOKUP_MS;
    const isMany = (calls.get(tool.name) ?? 0) >= tool.maxCalls || (tool.lookup && lookups >= MAX_LOOKUPS);
    if (!isLate && !isMany) return undefined;
    if (!tool.lookup) return { error: 'Too many calls in this reply. Answer with what you already have.' };
    const why = isLate ? 'There is no time left to look things up' : 'Too many look-ups';
    return {
      error: `${why} in this reply. Answer, or propose the change, with what you already have.`,
      cutShort: 'Left out, to answer sooner',
    };
  };

  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    afterAnswer: tool.afterAnswer,
    execute: async (raw, ctx) => {
      throwIfAborted(turn.signal);
      // parsed again here: unknown fields must be gone whatever the provider passed on
      const args = tool.parameters.safeParse(raw);
      if (!args.success) return { error: `Invalid arguments: ${clip(z.prettifyError(args.error), 500)}` };

      const key = `${tool.name}:${JSON.stringify(args.data)}`;
      const earlier = made.get(key);
      if (earlier) return { ...(await earlier), note: 'You already made this exact call in this reply.' };

      const refused = refuse(tool);
      if (refused) return refused;
      calls.set(tool.name, (calls.get(tool.name) ?? 0) + 1);
      if (tool.lookup) {
        lookups += 1;
        lookingSince = Math.min(lookingSince, Date.now());
      }

      const work = runGuarded(turn, tool, args.data, emit, ctx.signal);
      made.set(key, work);
      const result = await work;
      if ('error' in result) made.delete(key);
      return result;
    },
  }));
}
