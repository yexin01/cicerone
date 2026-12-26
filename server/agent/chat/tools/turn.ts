/**
 * One chat turn's tools and the guard rails around them: validated arguments, a budget so a looping
 * model stops, a time limit per call, bounded results, and failures that come back as `{ error }`
 * instead of ending the turn.
 */
import { z } from 'zod';
import type { ChatRequest, ChatStreamEvent } from '../../../../shared/api.ts';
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
  /** See `LlmToolDef.closing`. */
  closing: boolean;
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
  closing?: boolean;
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
    closing: def.closing ?? false,
    timeoutMs: def.timeoutMs ?? 15_000,
    label: (raw) => {
      const args = def.parameters.safeParse(raw);
      return args.success && def.label ? def.label(args.data) : def.fallbackLabel;
    },
    run: (args, run) => def.run(args as z.output<S>, run),
    summarize: def.summarize ?? (() => undefined),
  };
}

/** Calls allowed in one reply across all tools. */
export const MAX_TOOL_CALLS = 20;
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
  const signal = AbortSignal.any([turn.signal, timeout.signal, ...(callSignal ? [callSignal] : [])]);
  throwIfAborted(AbortSignal.any([turn.signal, ...(callSignal ? [callSignal] : [])]));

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
      return { error: 'That took too long, so it was abandoned.' };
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
  let total = 0;

  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    closing: tool.closing,
    execute: async (raw, ctx) => {
      throwIfAborted(turn.signal);
      // parsed again here: unknown fields must be gone whatever the provider passed on
      const args = tool.parameters.safeParse(raw);
      if (!args.success) return { error: `Invalid arguments: ${clip(z.prettifyError(args.error), 500)}` };

      const key = `${tool.name}:${JSON.stringify(args.data)}`;
      const earlier = made.get(key);
      if (earlier) return { ...(await earlier), note: 'You already made this exact call in this reply.' };

      const used = calls.get(tool.name) ?? 0;
      if (used >= tool.maxCalls || total >= MAX_TOOL_CALLS) {
        return { error: 'Too many tool calls in this reply. Answer with what you already have.' };
      }
      calls.set(tool.name, used + 1);
      total += 1;

      const work = runGuarded(turn, tool, args.data, emit, ctx.signal);
      made.set(key, work);
      const result = await work;
      if ('error' in result) made.delete(key);
      return result;
    },
  }));
}
