/** Reads the chunks of a Gemini stream into one model turn. */
import {
  FinishReason,
  UrlRetrievalStatus,
  type Candidate,
  type FunctionCall,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import type { SourceRef } from '../../../shared/schemas.ts';
import type { LlmTextResult, LlmUsage } from '../../types.ts';
import { Failure, type FailureKind } from './errors.ts';

export type Grounded = Pick<LlmTextResult, 'sources' | 'searchQueries' | 'searchEntryPointHtml'>;

export interface Turn extends Grounded {
  /** Every part exactly as received: thought signatures must be sent back unchanged. */
  parts: Part[];
  /** The visible text (no thought summaries). */
  text: string;
  calls: FunctionCall[];
  finishReason?: FinishReason;
  usage?: LlmUsage;
}

/* Grounding ------------------------------------------------------------------------------------- */

/** Links end up in the UI, so only web addresses pass. */
function webUrl(value: string | undefined): URL | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
}

/** Search results link through Google's redirector, whose own host says nothing about the source. */
const REDIRECT_HOST = 'vertexaisearch.cloud.google.com';
const DOMAIN_LIKE = /^[\w-]+(\.[\w-]+)+$/;

function domainOf(url: URL, title: string | undefined): string | undefined {
  if (url.hostname !== REDIRECT_HOST) return url.hostname.replace(/^www\./, '');
  return title && DOMAIN_LIKE.test(title) ? title.replace(/^www\./, '') : undefined;
}

function createGroundingCollector() {
  const sources = new Map<string, SourceRef>();
  const queries = new Set<string>();
  let html: string | undefined;

  const addSource = (uri: string | undefined, title?: string, domain?: string) => {
    const url = webUrl(uri);
    if (!url || !uri || sources.has(url.href)) return;
    const host = domain ?? domainOf(url, title);
    sources.set(url.href, {
      title: title?.trim() || host || url.hostname,
      url: uri,
      ...(host ? { domain: host } : {}),
      kind: 'web',
    });
  };

  return {
    add(candidate: Candidate): void {
      const metadata = candidate.groundingMetadata;
      for (const { web } of metadata?.groundingChunks ?? []) {
        if (web) addSource(web.uri, web.title, web.domain);
      }
      for (const query of metadata?.webSearchQueries ?? []) queries.add(query);
      html = metadata?.searchEntryPoint?.renderedContent || html;
      for (const page of candidate.urlContextMetadata?.urlMetadata ?? []) {
        if (page.urlRetrievalStatus === UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS) {
          addSource(page.retrievedUrl);
        }
      }
    },
    result(): Grounded {
      return {
        sources: [...sources.values()],
        ...(queries.size > 0 ? { searchQueries: [...queries] } : {}),
        ...(html ? { searchEntryPointHtml: html } : {}),
      };
    },
  };
}

/* Usage ----------------------------------------------------------------------------------------- */

function toUsage(meta: GenerateContentResponse['usageMetadata']): LlmUsage | undefined {
  if (!meta) return undefined;
  const { promptTokenCount, toolUsePromptTokenCount, candidatesTokenCount } = meta;
  return {
    inputTokens:
      promptTokenCount === undefined ? undefined : promptTokenCount + (toolUsePromptTokenCount ?? 0),
    outputTokens: candidatesTokenCount,
    thoughtTokens: meta.thoughtsTokenCount,
    totalTokens: meta.totalTokenCount,
  };
}

export function addUsage(a: LlmUsage | undefined, b: LlmUsage | undefined): LlmUsage | undefined {
  if (!a || !b) return a ?? b;
  const sum = (x?: number, y?: number) =>
    x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0);
  return {
    inputTokens: sum(a.inputTokens, b.inputTokens),
    outputTokens: sum(a.outputTokens, b.outputTokens),
    thoughtTokens: sum(a.thoughtTokens, b.thoughtTokens),
    totalTokens: sum(a.totalTokens, b.totalTokens),
  };
}

/* The turn -------------------------------------------------------------------------------------- */

const BLOCKED = new Set<FinishReason>([
  FinishReason.SAFETY,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
  FinishReason.IMAGE_SAFETY,
  FinishReason.IMAGE_PROHIBITED_CONTENT,
  FinishReason.MODEL_ARMOR,
  FinishReason.PUP_LIMITED_DISABLED,
]);
const BROKEN = new Set<FinishReason>([
  FinishReason.RECITATION,
  FinishReason.LANGUAGE,
  FinishReason.OTHER,
  FinishReason.ESCALATION,
  FinishReason.MALFORMED_FUNCTION_CALL,
  FinishReason.UNEXPECTED_TOOL_CALL,
  FinishReason.TOO_MANY_TOOL_CALLS,
  FinishReason.MISSING_THOUGHT_SIGNATURE,
  FinishReason.MALFORMED_RESPONSE,
]);

/** Now and then a model writes its call into the text, as code, instead of making it. */
const WRITTEN_CALLS = [
  '```tool_code',
  '```tool_call',
  '```pythonprint(default_api',
  'print(default_api',
  'default_api',
];

/** An empty object or a bare empty string carries nothing; anything else (a signature) is kept. */
const isNoise = (part: Part) => {
  const keys = Object.keys(part);
  return keys.length === 0 || (keys.length === 1 && part.text === '');
};

export interface TurnCollector {
  /** Takes in one chunk and returns the text it added, or nothing at all if the model said nothing. */
  add(response: GenerateContentResponse): string | undefined;
  /** Throws a `Failure` unless the turn is complete and usable. */
  finish(): Turn;
}

/** The turn of a model that had nothing to add to an answer already given. */
export const silentTurn = (): Turn => ({ parts: [], text: '', calls: [], sources: [] });

/** With `mayBeEmpty` a turn is complete without a word, unless it is the output limit that left none. */
export function createTurnCollector({ mayBeEmpty = false }: { mayBeEmpty?: boolean } = {}): TurnCollector {
  const parts: Part[] = [];
  const calls: FunctionCall[] = [];
  const grounding = createGroundingCollector();
  let text = '';
  let finishReason: FinishReason | undefined;
  let usage: LlmUsage | undefined;
  let blocked = false;
  /** The beginning, as long as it can still become a call written as code. */
  let held: string | undefined = '';
  let isCode = false;

  const pass = (delta: string): string => {
    if (held === undefined) return isCode ? '' : delta;
    held += delta;
    const start = held.replace(/\s+/g, '');
    isCode = WRITTEN_CALLS.some((call) => start.startsWith(call));
    if (!isCode && !finishReason && WRITTEN_CALLS.some((call) => call.startsWith(start))) return '';
    const opening = held;
    held = undefined;
    return isCode ? '' : opening;
  };

  return {
    add(response) {
      blocked ||= Boolean(response.promptFeedback?.blockReason);
      // within one turn every chunk reports the running total, so the last one wins
      usage = toUsage(response.usageMetadata) ?? usage;
      const candidate = response.candidates?.[0];
      if (!candidate) return undefined;
      if (candidate.finishReason && candidate.finishReason !== FinishReason.FINISH_REASON_UNSPECIFIED) {
        finishReason = candidate.finishReason;
      }
      grounding.add(candidate);
      // blocked content must not be passed on, even the part that came with the verdict
      if (candidate.finishReason && BLOCKED.has(candidate.finishReason)) return undefined;

      const said = (candidate.content?.parts ?? []).filter((part) => !isNoise(part));
      let delta = '';
      for (const part of said) {
        parts.push(part);
        if (part.functionCall) calls.push(part.functionCall);
        else if (part.text && !part.thought) delta += part.text;
      }
      text += delta;
      const passed = pass(delta);
      return passed || said.length > 0 ? passed : undefined;
    },

    finish() {
      const failure = (kind: FailureKind, detail?: string) => new Failure(kind, { detail, usage });
      if (blocked || (finishReason && BLOCKED.has(finishReason))) throw failure('safety');
      if (finishReason && BROKEN.has(finishReason)) {
        throw failure('bad_reply', `finishReason ${finishReason}`);
      }
      if (!finishReason) throw failure('truncated');
      if (isCode && calls.length === 0) throw failure('bad_reply', 'call written as text');
      if (isCode) text = '';
      if (!text && calls.length === 0) {
        if (finishReason === FinishReason.MAX_TOKENS) throw failure('out_of_tokens');
        if (!mayBeEmpty) throw failure('empty');
      }
      return { parts, text, calls, finishReason, usage, ...grounding.result() };
    },
  };
}
