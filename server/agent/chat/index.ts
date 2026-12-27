/**
 * The chat agent: one tool-calling loop whose text and tool activity are streamed to the traveler.
 * Tools report through `emit`; changes to the trip are only ever proposed.
 */
import type { ChatRequest } from '../../../shared/api.ts';
import { anySignal } from '../../lib/abort.ts';
import { abortedError, AppError, throwIfAborted } from '../../lib/errors.ts';
import { requireLlm } from '../../lib/llm.ts';
import { LlmError, type AppDeps, type LlmAgentEvent } from '../../types.ts';
import { buildHistory } from './history.ts';
import { systemPrompt } from './prompt.ts';
import { defaultSuggestions } from './suggestions.ts';
import { createLinkFilter, oneLine, withoutUrls } from './text.ts';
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
/** For the whole reply: the provider's own limits are per model turn, so eight could add up. */
export const TURN_BUDGET_MS = 180_000;
/** Events that leave the traveler with something, whatever happens to the answer afterwards. */
const CONTENT = new Set(['places', 'proposal', 'grounded', 'grounding', 'memory']);
const FALLBACK_LABEL = 'Working on it';
const FAILED = 'That did not work.';
/** "I've added the Colosseum to day 2.": changes are only ever drafted, for the traveler to apply. */
const CLAIMS_CHANGE =
  /(?<!\bif )\bI(?:['’]ve| have)?(?: (?:just|now|also|already))? (?:added|moved|removed|replaced|swapped|deleted|rescheduled|shifted|updated|changed|extended|shortened|cancell?ed)\b/i;
const NOT_CHANGED =
  'Nothing in your plan has changed with this answer. If you want the change, ask me to draft it for you to review.';
const NOT_APPLIED = 'Your plan has not changed yet: apply the suggested change to make it.';

const isResult = (value: unknown): value is ToolResult => typeof value === 'object' && value !== null;

/** Turns agent events into stream events, keeping track of what the traveler has read. */
function narrator(tools: ChatTool[], emit: ChatEmit) {
  const labels = new Map<string, string>();
  const links = createLinkFilter();
  /** What the model wrote, what of it reached the traveler, and the tools it called since. */
  const state = { written: '', shown: '', afterTool: false, since: [] as string[] };

  const send = async (delta: string) => {
    if (!delta) return;
    state.shown += delta;
    await emit({ type: 'text', delta });
  };
  const flush = () => send(links.flush());

  const say = async (delta: string) => {
    if (!delta) return;
    // text on both sides of a tool call would otherwise run together
    const glue = state.afterTool && /\S$/.test(state.written) && /^\S/.test(delta) ? '\n\n' : '';
    state.afterTool = false;
    state.since = [];
    state.written += glue + delta;
    await send(links.push(glue + delta));
  };

  const handle = async (event: LlmAgentEvent) => {
    if (event.type === 'text-delta') return say(event.text);
    if (event.type === 'finish') {
      // a provider that does not stream still has to be heard
      if (!state.written && event.stopReason !== 'aborted') await say(event.text);
      return flush();
    }
    const tool = tools.find((t) => t.name === event.name);
    const name = oneLine(event.name, 64);
    if (event.type === 'tool-call') {
      const label = oneLine(withoutUrls(tool?.label(event.args) ?? FALLBACK_LABEL), 160);
      labels.set(event.id, label);
      await flush();
      state.afterTool = true;
      state.since.push(event.name);
      await emit({ type: 'tool', id: event.id, name, status: 'start', label });
      return;
    }
    const result = isResult(event.result) ? event.result : {};
    const failed = event.error !== undefined || result.error !== undefined;
    const cutShort = typeof result.cutShort === 'string' ? result.cutShort : undefined;
    // tool errors are written for the model; only the tool's own summary reaches the traveler
    const summary =
      cutShort ??
      (event.error === undefined ? tool?.summarize(result) : undefined) ??
      (failed ? FAILED : undefined);
    await emit({
      type: 'tool',
      id: event.id,
      name,
      status: failed ? 'error' : 'done',
      label: labels.get(event.id) ?? FALLBACK_LABEL,
      ...(summary ? { summary: oneLine(summary, 160) } : {}),
    });
  };

  return { handle, say, flush, state };
}

type Ending = 'complete' | 'max-steps' | 'aborted' | 'cut-short';

/** Said when a turn would otherwise end without an answer to what was shown. */
function closingLine(turn: Turn, ending: Ending, produced: Set<string>): string {
  if (turn.flags.proposed) return 'I have drafted a change for you to review.';
  if (ending === 'max-steps') return 'I stopped after several lookups. Ask me to continue if you need more.';
  if (turn.flags.places) return ending === 'cut-short' ? 'The places I found are shown above.' : '';
  // a grounded answer or a remembered preference speaks for itself; a bare source list does not
  if (produced.has('grounded') || produced.has('memory')) return '';
  if (produced.has('grounding')) return 'I could not sum these up. The sources have the details.';
  return 'I could not put an answer together. Please try asking another way.';
}

/** Reads events until the signal aborts, even from a provider that does not watch it. */
async function* untilAborted<T>(source: AsyncIterable<T>, signal: AbortSignal): AsyncIterable<T> {
  const iterator = source[Symbol.asyncIterator]();
  let stop = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(abortedError(signal.reason));
    signal.addEventListener('abort', stop, { once: true });
  });
  aborted.catch(() => {});
  try {
    for (;;) {
      throwIfAborted(signal);
      const next = await Promise.race([iterator.next(), aborted]);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', stop);
    // not awaited: a provider stuck in a call must not hold up the reply
    void iterator.return?.()?.catch(() => {});
  }
}

/** The provider reports a cancelled loop by throwing, or by finishing as `aborted`. */
const isAbort = (err: unknown) =>
  (err instanceof LlmError || err instanceof AppError) && err.code === 'aborted';

export async function runChat(
  deps: AppDeps,
  req: ChatRequest,
  emit: ChatEmit,
  signal: AbortSignal,
  { budgetMs = TURN_BUDGET_MS }: { budgetMs?: number } = {},
): Promise<void> {
  const llm = requireLlm(deps);
  // a cancelled request is nobody's failure: it ends without a word
  if (signal.aborted) return;

  const budget = new AbortController();
  const stop = anySignal([signal, budget.signal]);
  const produced = new Set<string>();
  const watched: ChatEmit = async (event) => {
    if (CONTENT.has(event.type)) produced.add(event.type);
    await emit(event);
  };

  const turn = createTurn(deps, llm, req, stop);
  const tools = createChatTools(turn);
  const history = buildHistory(req.messages);
  const { handle, say, flush, state } = narrator(tools, watched);
  const afterwards = new Set(tools.filter((tool) => tool.afterAnswer).map((tool) => tool.name));
  /** Whether everything called since the last words belongs after an answer, so that they were one. */
  const answered = () =>
    state.shown.trim() !== '' && state.since.length > 0 && state.since.every((name) => afterwards.has(name));

  let ending: Ending = 'complete';
  const timer = setTimeout(() => budget.abort(), budgetMs);
  try {
    const events = llm.runAgent({
      tier: 'fast',
      // the traveler waits for every step, and the tools work out and check what is proposed
      thinking: 'off',
      purpose: 'chat.agent',
      system: systemPrompt(deps, req, history),
      messages: history.messages,
      tools: toLlmTools(turn, tools, watched),
      maxSteps: MAX_STEPS,
      signal: stop,
    });
    for await (const event of untilAborted(events, stop)) {
      if (event.type === 'finish') ending = event.stopReason;
      await handle(event);
    }
  } catch (err) {
    if (signal.aborted) return;
    if (!budget.signal.aborted) {
      if (isAbort(err)) return;
      // a model that fails or says nothing after its results are on screen does not undo them
      if (!(err instanceof LlmError && (produced.size > 0 || answered()))) {
        // whatever was said before a failure is still the traveler's to read
        await flush();
        throw err;
      }
      deps.logger.warn('chat ended without a closing answer', { code: err.code });
      ending = 'cut-short';
    }
  } finally {
    clearTimeout(timer);
  }
  if (signal.aborted) return;
  const outOfTime = budget.signal.aborted;
  if (ending === 'aborted' && !outOfTime) return;
  await flush();

  if (outOfTime) {
    deps.logger.warn('chat ran out of time', { budgetMs });
    if (produced.size === 0 && !state.shown.trim()) {
      throw new AppError('timeout', 'That took too long. Please try again.');
    }
    ending = 'cut-short';
  }
  const unanswered = !state.shown.trim() || (ending !== 'complete' && state.afterTool && !answered());
  let closing = unanswered ? closingLine(turn, ending, produced) : '';
  if (outOfTime && !turn.flags.proposed) closing = 'I ran out of time before finishing this answer.';
  if (!closing && req.itinerary && CLAIMS_CHANGE.test(state.shown)) {
    closing = turn.flags.proposed ? NOT_APPLIED : NOT_CHANGED;
  }
  if (closing) {
    // on a line of its own after whatever was said before
    state.afterTool = true;
    await say(closing);
    await flush();
  }
  if (!turn.flags.suggested) {
    await emit({ type: 'suggestions', prompts: defaultSuggestions(req, turn.flags) });
  }
}
