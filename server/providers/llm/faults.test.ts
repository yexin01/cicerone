/**
 * Conversations with models that fail at random: whatever they do, each answer is by one of them, whole and
 * in order, no step costs more requests or time than it may, and nothing goes on when it is over.
 */
import { FinishReason, type Content, type GenerateContentResponse, type Part } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { random } from '../../../shared/__fixtures__/builders.ts';
import type { LlmToolDef } from '../../types.ts';
import {
  apiError,
  callPart,
  chunk,
  reply,
  retryInfo,
  setup,
  zeroQuota,
  type Outcome,
  type Recorded,
} from './__fixtures__/fakeGemini.ts';

const CONVERSATIONS = 400;
const STEPS = 4;
const MAX_AT_ONCE = 6;
const MAX_PER_STEP = 12;
/** The fast tier gives a turn a minute, half as much again to one that is under way, and a tool a second. */
const STEP_MS = 91_000;

const REFUSALS: ((random: number) => Outcome)[] = [
  () => apiError(503),
  (random) => apiError(429, 'x', [retryInfo(`${Math.ceil(random * 80)}s`)]),
  zeroQuota,
  () => reply([]),
  () => reply([], { finishReason: FinishReason.MALFORMED_FUNCTION_CALL }),
  () => new TypeError('fetch failed'),
];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Request {
  signal?: AbortSignal;
  isOver: boolean;
  isWhole: boolean;
}

/** Returns what is wrong once the conversation has come to its end. */
async function problemsAfter(seed: number): Promise<string[]> {
  const next = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  /** How often a request is never answered, and how often it goes wrong in another way. */
  const [silence, trouble] = [next() ** 2, next() / 2];
  const problems: string[] = [];
  const requests: Request[] = [];
  /** How many requests there were with so many messages, which grow in number with each step. */
  const perStep = new Map<number, number>();
  let isBeingRead = false;
  const open = () => requests.filter((request) => !request.isOver && !request.signal?.aborted).length;

  /** Every piece of text names the request it answers and its place in the answer. */
  const piece = (request: number, index: number): Part => ({ text: `<${request}.${index}>` });
  const pieces = (text: string) =>
    [...text.matchAll(/<(\d+)\.(\d+)>/g)].map(([, by, at]) => [Number(by), Number(at)]);
  const checkText = (text: string) => {
    const found = pieces(text);
    if (new Set(found.map(([by]) => by)).size > 1) problems.push(`several requests wrote ${text}`);
    if (found.some(([, at], index) => at !== index)) problems.push(`${text} is out of order`);
  };

  const checkHistory = ({ model, contents }: Recorded) => {
    for (const content of contents.filter(({ role }: Content) => role === 'model')) {
      const parts = content.parts ?? [];
      for (const [by] of pieces(parts.map(({ text }) => text ?? '').join('')))
        if (!requests[by!]?.isWhole) problems.push(`the history holds a part of an answer that was dropped`);
      const signature = parts.find(({ functionCall }) => functionCall)?.thoughtSignature;
      if (signature !== model && signature !== 'skip_thought_signature_validator')
        problems.push(`${model} gets the signature of ${signature ?? 'nobody'}`);
    }
  };

  async function* say(request: Request, parts: Part[][], end: 'well' | 'early' | 'never') {
    const chunks: GenerateContentResponse[] = parts.map((said) => chunk(said));
    if (end === 'well') chunks.push(reply([]));
    for (const said of chunks) {
      await wait(next() * 9000);
      request.isWhole = said === chunks.at(-1) && end === 'well';
      yield said;
    }
    if (end === 'never') await new Promise<never>(() => {});
    request.isOver = true;
  }

  const answer = async (recorded: Recorded): Promise<Outcome> => {
    checkHistory(recorded);
    const { model, signal, config } = recorded;
    const request: Request = { signal, isOver: false, isWhole: false };
    const id = requests.push(request) - 1;
    if (open() > MAX_AT_ONCE) problems.push(`${open()} requests at once`);
    const step = recorded.contents.length;
    perStep.set(step, (perStep.get(step) ?? 0) + 1);
    if (perStep.get(step)! > MAX_PER_STEP) problems.push(`more than ${MAX_PER_STEP} requests for one step`);
    if (isBeingRead) problems.push('asks again although an answer is being read');

    if (next() < silence) return 'hang';
    if (next() < trouble) {
      await wait(next() * 2000);
      request.isOver = true;
      return pick(REFUSALS)(next());
    }
    const parts = Array.from({ length: Math.ceil(next() * 3) }, (_, index) => [piece(id, index)]);
    if (!config.toolConfig && next() < 0.7)
      parts.push([callPart('look', {}, `call-${id}`, model), callPart('look', {}, `also-${id}`)]);
    return say(request, parts, next() < trouble / 2 ? pick(['early', 'never']) : 'well');
  };

  const look: LlmToolDef = {
    name: 'look',
    description: 'Look something up.',
    parameters: z.object({}),
    execute: () => wait(next() * 1000),
  };
  const { llm } = setup(answer);
  const leaving = new AbortController();
  if (next() < 0.2) setTimeout(() => leaving.abort(), next() * 60_000);
  let patience = next() < 0.1 ? Math.ceil(next() * 5) : Infinity;

  const started = Date.now();
  const conversation = (async () => {
    let text = '';
    const messages = [{ role: 'user' as const, text: 'What should I do in Rome?' }];
    for await (const event of llm.runAgent({
      tier: 'fast',
      thinking: 'off',
      messages,
      tools: [look],
      maxSteps: STEPS,
      signal: leaving.signal,
    })) {
      isBeingRead = event.type === 'text-delta';
      if (event.type === 'text-delta') text += event.text;
      if (event.type === 'tool-call') {
        checkText(text);
        text = '';
      }
      if (event.type === 'finish') checkText(text);
      if (--patience === 0) break;
    }
  })().then(
    () => 'ended',
    () => 'failed',
  );

  await vi.advanceTimersByTimeAsync(STEPS * STEP_MS);
  if ((await Promise.race([conversation, Promise.resolve('goes on')])) === 'goes on')
    problems.push(`still goes on after ${Date.now() - started} ms`);
  if (open() > 0) problems.push(`${open()} requests are still open`);
  const asked = requests.length;
  await vi.advanceTimersByTimeAsync(2 * STEP_MS);
  if (requests.length > asked) problems.push('asks again after the end');
  return problems.map((problem) => `conversation ${seed}: ${problem}`);
}

describe('any conversation', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps to the rules when models fail at random', async () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= CONVERSATIONS; seed++) problems.push(...(await problemsAfter(seed)));
    expect(problems).toEqual([]);
  }, 30_000);
});
