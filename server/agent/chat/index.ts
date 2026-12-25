/**
 * The chat agent: one tool-calling loop whose text and tool activity are streamed to the traveler.
 * Tools report through `emit`; changes to the trip are only ever proposed.
 */
import type { ChatRequest } from '../../../shared/api.ts';
import { abortedError, throwIfAborted } from '../../lib/errors.ts';
import { requireLlm } from '../../lib/llm.ts';
import type { AppDeps, LlmAgentEvent } from '../../types.ts';
import { buildHistory } from './history.ts';
import { systemPrompt } from './prompt.ts';
import { defaultSuggestions } from './suggestions.ts';
import { oneLine } from './text.ts';
import { createChatTools } from './tools/index.ts';
import {
  createTurn,
  toLlmTools,
  type ChatEmit,
  type ChatTool,
  type ToolResult,
  type Turn,
} from './tools/turn.ts';

export type { ChatEmit };

const MAX_STEPS = 8;
const FALLBACK_LABEL = 'Working on it';
const FAILED = 'That did not work.';

const isResult = (value: unknown): value is ToolResult => typeof value === 'object' && value !== null;

/** Turns agent events into stream events, keeping track of what the traveler has read. */
function narrator(tools: ChatTool[], emit: ChatEmit) {
  const labels = new Map<string, string>();
  const state = { text: '', afterTool: false };

  const say = async (delta: string) => {
    if (!delta) return;
    // text on both sides of a tool call would otherwise run together
    const glue = state.afterTool && /\S$/.test(state.text) && /^\S/.test(delta) ? '\n\n' : '';
    state.afterTool = false;
    state.text += glue + delta;
    await emit({ type: 'text', delta: glue + delta });
  };

  const handle = async (event: LlmAgentEvent) => {
    if (event.type === 'text-delta') return say(event.text);
    if (event.type === 'finish') {
      if (event.stopReason === 'aborted') throw abortedError();
      // a provider that does not stream still has to be heard
      if (!state.text) await say(event.text);
      return;
    }
    const tool = tools.find((t) => t.name === event.name);
    const name = oneLine(event.name, 64);
    if (event.type === 'tool-call') {
      const label = tool?.label(event.args) ?? FALLBACK_LABEL;
      labels.set(event.id, label);
      state.afterTool = true;
      await emit({ type: 'tool', id: event.id, name, status: 'start', label });
      return;
    }
    const result = isResult(event.result) ? event.result : {};
    const failed = event.error !== undefined || result.error !== undefined;
    // tool errors are written for the model; only the tool's own summary reaches the traveler
    const summary =
      (event.error === undefined ? tool?.summarize(result) : undefined) ?? (failed ? FAILED : undefined);
    await emit({
      type: 'tool',
      id: event.id,
      name,
      status: failed ? 'error' : 'done',
      label: labels.get(event.id) ?? FALLBACK_LABEL,
      ...(summary ? { summary: oneLine(summary, 160) } : {}),
    });
  };

  return { handle, say, state };
}

/** Said when a turn would otherwise end without a word and without anything to show. */
function closingLine(turn: Turn, stopReason: string): string {
  if (turn.flags.proposed) return 'I have drafted a change for you to review.';
  if (stopReason === 'max-steps')
    return 'I stopped after several lookups. Ask me to continue if you need more.';
  if (turn.flags.web || turn.flags.places) return '';
  return 'I could not put an answer together. Please try asking another way.';
}

export async function runChat(
  deps: AppDeps,
  req: ChatRequest,
  emit: ChatEmit,
  signal: AbortSignal,
): Promise<void> {
  const llm = requireLlm(deps);
  throwIfAborted(signal);

  const turn = createTurn(deps, llm, req, signal);
  const tools = createChatTools(turn);
  const history = buildHistory(req.messages);
  const { handle, say, state } = narrator(tools, emit);

  const events = llm.runAgent({
    tier: 'smart',
    purpose: 'chat.agent',
    system: systemPrompt(deps, req, history),
    messages: history.messages,
    tools: toLlmTools(turn, tools, emit),
    maxSteps: MAX_STEPS,
    signal,
  });

  let stopReason = 'complete';
  for await (const event of events) {
    throwIfAborted(signal);
    if (event.type === 'finish') stopReason = event.stopReason;
    await handle(event);
  }
  throwIfAborted(signal);

  if (!state.text.trim() || (stopReason === 'max-steps' && state.afterTool)) {
    await say(closingLine(turn, stopReason));
  }
  if (!turn.flags.suggested) {
    await emit({ type: 'suggestions', prompts: defaultSuggestions(req, turn.flags) });
  }
}
