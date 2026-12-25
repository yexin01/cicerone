/**
 * The chat agent.
 *
 * Foundation version: one agent loop with a small tool set. Tools report to the client through
 * `emit`; changes to the trip are only ever proposed. Replace the insides; keep the exports.
 */
import { z } from 'zod';
import type { ChatRequest, ChatStreamEvent } from '../../../shared/api.ts';
import { ItineraryOpSchema, type ItineraryOp } from '../../../shared/ops.ts';
import { MemoryKindSchema } from '../../../shared/profile.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from '../../lib/prompt.ts';
import { LlmError, type AppDeps, type LlmProvider, type LlmToolDef } from '../../types.ts';

export type ChatEmit = (event: ChatStreamEvent) => void | Promise<void>;

const DEFAULT_SUGGESTIONS = [
  'What should I do on day 1?',
  'Find a good place for dinner',
  'Add a coffee break',
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface ChatTool extends LlmToolDef<any> {
  /** What the traveler reads while the tool runs. */
  label: (args: unknown) => string;
}

function tool<A>(def: LlmToolDef<A> & { label: string | ((args: A) => string) }): ChatTool {
  const { label, ...rest } = def;
  return {
    ...rest,
    label: typeof label === 'string' ? () => label : (args) => label(args as A),
  };
}

/** Explains what is wrong with a proposed operation, or returns undefined when it can be applied. */
function problemWith(op: ItineraryOp, itinerary: Itinerary): string | undefined {
  const day = (n: number) => itinerary.days.find((d) => d.dayNumber === n);
  const activity = (id: string) => itinerary.days.flatMap((d) => d.activities).find((a) => a.id === id);

  if ('dayNumber' in op && !day(op.dayNumber)) return `There is no day ${op.dayNumber}.`;
  if (op.op === 'move_activity' && !day(op.toDayNumber)) return `There is no day ${op.toDayNumber}.`;
  if (op.op === 'add_activity' && op.afterActivityId && !activity(op.afterActivityId)) {
    return `There is no activity ${op.afterActivityId}.`;
  }
  if (op.op === 'reorder_day') {
    const ids = new Set(day(op.dayNumber)?.activities.map((a) => a.id));
    if (op.activityIds.length !== ids.size || !op.activityIds.every((id) => ids.has(id))) {
      return 'reorder_day needs every activity id of that day exactly once.';
    }
  }
  if ('activityId' in op && op.op !== 'add_activity') {
    const target = activity(op.activityId);
    if (!target) return `There is no activity ${op.activityId}.`;
    if (target.isLocked && op.op !== 'update_activity') {
      return `"${target.title}" is locked by the traveler and must stay.`;
    }
  }
  return undefined;
}

function chatTools(deps: AppDeps, llm: LlmProvider, req: ChatRequest, emit: ChatEmit): ChatTool[] {
  const { itinerary, context } = req;
  let proposals = 0;

  const tripTools: ChatTool[] = itinerary
    ? [
        tool({
          name: 'get_itinerary',
          description: 'Read the trip the traveler is looking at.',
          label: 'Reading your plan',
          parameters: z.object({}),
          execute: () =>
            Promise.resolve({
              destination: itinerary.destination,
              currency: itinerary.currency,
              days: itinerary.days.map((d) => ({
                dayNumber: d.dayNumber,
                date: d.date,
                activities: d.activities.map(({ id, time, title, type, isLocked }) => ({
                  id,
                  time,
                  title,
                  type,
                  isLocked,
                })),
              })),
            }),
        }),
        tool({
          name: 'propose_changes',
          description: 'Propose edits to the trip. Nothing changes until the traveler accepts.',
          label: 'Drafting changes to your plan',
          parameters: z.object({
            summary: z.string().min(1).max(200),
            rationale: z.string().max(400).optional(),
            ops: z.array(ItineraryOpSchema).min(1).max(40),
          }),
          execute: async ({ summary, rationale, ops }) => {
            const problem = ops.map((op) => problemWith(op, itinerary)).find(Boolean);
            if (problem) throw new Error(problem);
            proposals += 1;
            const change = { id: `change-${proposals}`, summary, rationale, ops };
            await emit({ type: 'proposal', change });
            return { proposed: true, id: change.id };
          },
        }),
      ]
    : [];

  const webTools: ChatTool[] = deps.env.geminiSearchGrounding
    ? [
        tool({
          name: 'search_web',
          description: 'Look up current information such as closures, strikes, events or weather.',
          label: 'Checking the web',
          parameters: z.object({ query: z.string().min(1).max(300) }),
          execute: async ({ query }, { signal }) => {
            try {
              const answer = await llm.generateText({
                tier: 'fast',
                purpose: 'chat.grounded',
                prompt: query,
                grounding: { googleSearch: true },
                signal,
              });
              // grounded answers are shown as they are; the model must not rewrite them
              await emit({
                type: 'grounded',
                answer: {
                  text: answer.text,
                  grounding: {
                    sources: answer.sources,
                    searchQueries: answer.searchQueries,
                    searchEntryPointHtml: answer.searchEntryPointHtml,
                  },
                  generatedAt: deps.now().toISOString(),
                  query,
                },
              });
              return { shown: true, note: 'The answer is on screen with its sources. Do not repeat it.' };
            } catch (err) {
              if (err instanceof LlmError && err.code === 'grounding_unavailable') {
                return { shown: false, note: 'Live web search is not available right now.' };
              }
              throw err;
            }
          },
        }),
      ]
    : [];

  return [
    ...tripTools,
    ...webTools,
    tool({
      name: 'search_places',
      description: 'Find real places. The results are shown to the traveler as cards.',
      label: ({ query }) => `Searching places for "${clip(query, 60)}"`,
      parameters: z.object({
        query: z.string().min(1).max(200),
        type: z.string().max(60).optional(),
        openNow: z.boolean().optional(),
      }),
      execute: async ({ query, type, openNow }, { signal }) => {
        const near = context?.userLocation ?? itinerary?.center;
        const places = await deps.places.searchText({ query, type, openNow, near, limit: 6, signal });
        if (places.length > 0) await emit({ type: 'places', places });
        return places.map(({ name, primaryType, rating }) => ({ name, type: primaryType, rating }));
      },
    }),
    tool({
      name: 'remember_preference',
      description: 'Note a lasting preference. The traveler decides whether it is saved.',
      label: 'Noting a preference',
      parameters: z.object({ text: z.string().min(1).max(300), kind: MemoryKindSchema }),
      execute: async ({ text, kind }) => {
        const item = {
          id: stableId('mem', kind, text),
          text,
          kind,
          source: 'chat' as const,
          confidence: 0.8,
          createdAt: deps.now().toISOString(),
        };
        await emit({ type: 'memory', items: [item] });
        return { noted: true };
      },
    }),
    tool({
      name: 'cite_sources',
      description: 'Find encyclopedia articles about a topic and show them as sources.',
      label: 'Looking up sources',
      parameters: z.object({ topic: z.string().min(1).max(200) }),
      execute: async ({ topic }, { signal }) => {
        const found = await deps.knowledge.search({
          query: topic,
          near: itinerary?.center,
          limit: 3,
          signal,
        });
        const sources = found.map(({ title, url }) => ({ title, url, kind: 'wikipedia' as const }));
        if (sources.length > 0) await emit({ type: 'grounding', grounding: { sources } });
        return found.map(({ title, extract }) => ({ title, extract }));
      },
    }),
  ];
}

function systemPrompt(req: ChatRequest): string {
  const notes = [
    ...(req.profile?.memories.map((m) => m.text) ?? []),
    req.itinerary ? `Trip to ${req.itinerary.destination}.` : 'No trip is open.',
    req.context?.selectedDayNumber ? `Day ${req.context.selectedDayNumber} is on screen.` : '',
    req.context?.today ? `Today is ${req.context.today} ${req.context.localTime ?? ''}.` : '',
  ].filter(Boolean);
  const { block, nonce } = fenceUntrusted(notes.join('\n'), { maxChars: 4000, label: 'context' });
  return [
    'You are Cicerone, a friendly and concise travel companion.',
    'Use the tools for facts about places and the web. Propose trip changes, never claim to have made them.',
    UNTRUSTED_RULE(nonce),
    block,
  ].join('\n');
}

export async function runChat(
  deps: AppDeps,
  req: ChatRequest,
  emit: ChatEmit,
  signal: AbortSignal,
): Promise<void> {
  const llm = requireLlm(deps);
  const tools = chatTools(deps, llm, req, emit);
  const labels = new Map<string, string>();

  const events = llm.runAgent({
    tier: 'fast',
    purpose: 'chat.agent',
    system: systemPrompt(req),
    messages: req.messages.map(({ role, text }) => ({ role, text: clip(text, 8000) })),
    tools,
    maxSteps: 8,
    signal,
  });

  for await (const event of events) {
    if (event.type === 'text-delta') {
      await emit({ type: 'text', delta: event.text });
    } else if (event.type === 'tool-call') {
      const used = tools.find((t) => t.name === event.name);
      const args = used?.parameters.safeParse(event.args);
      const label = used && args?.success ? used.label(args.data) : 'Working on it';
      labels.set(event.id, label);
      await emit({ type: 'tool', id: event.id, name: event.name, status: 'start', label });
    } else if (event.type === 'tool-result') {
      await emit({
        type: 'tool',
        id: event.id,
        name: event.name,
        status: event.error === undefined ? 'done' : 'error',
        label: labels.get(event.id) ?? 'Working on it',
        // tool errors are written for the model, not for the traveler
        summary: event.error === undefined ? undefined : 'That did not work.',
      });
    }
  }
  throwIfAborted(signal);
  await emit({ type: 'suggestions', prompts: DEFAULT_SUGGESTIONS });
}
