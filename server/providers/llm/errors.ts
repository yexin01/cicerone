/**
 * Everything that can go wrong with a Gemini call, first as a `Failure` (what happened, which decides
 * retries and model fallback) and at the boundary as an `LlmError` with a message of our own: upstream
 * bodies can carry request values, so they never reach a caller.
 */
import { ApiError } from '@google/genai';
import { clip } from '../../lib/prompt.ts';
import { redactText } from '../../lib/logger.ts';
import { LlmError, type LlmErrorCode, type LlmGrounding, type LlmUsage } from '../../types.ts';

export type FailureKind =
  | 'model_missing'
  /** 403 that is not about the key itself: this model (or tool) is not open to it. */
  | 'model_forbidden'
  | 'quota_zero'
  /** A daily quota is used up: waiting a few seconds will not help. */
  | 'quota_exhausted'
  | 'rate_limited'
  | 'overloaded'
  | 'server'
  | 'gateway_timeout'
  /** It took the request and then said nothing for too long, which is how some of them are overloaded. */
  | 'silent'
  | 'network'
  /** The key or its billing account is refused: neither a wait nor another model helps. */
  | 'auth'
  | 'bad_request'
  | 'schema_rejected'
  | 'grounding'
  | 'unsupported'
  | 'safety'
  /** A candidate with neither text nor a function call. */
  | 'empty'
  | 'out_of_tokens'
  /** A stream that ended without a finish reason. */
  | 'truncated'
  /** A finish reason such as a malformed function call: another attempt may work. */
  | 'bad_reply'
  | 'aborted'
  | 'timeout'
  | 'unknown';

export type GroundingTool = 'googleSearch' | 'urlContext';

/**
 * What the upstream error talks about, read from the full text before it is discarded. `perModel` is a
 * quota that each model has of its own; `unspecified` is an error that names nothing: a bare 400, or a
 * 429 without the quota it met.
 */
export type Topic = GroundingTool | 'grounding' | 'json' | 'schema' | 'media' | 'perModel' | 'unspecified';

export interface FailureInit {
  status?: number;
  retryDelayMs?: number;
  /** Clipped, value-free summary of the upstream message, for the log only. */
  detail?: string;
  topics?: readonly Topic[];
  /** For `grounding`: the tools the API objected to. */
  tools?: GroundingTool[];
  /** What a reply cost that was of no use. */
  usage?: LlmUsage;
}

export class Failure extends Error {
  readonly kind: FailureKind;
  readonly status?: number;
  readonly retryDelayMs?: number;
  readonly detail?: string;
  readonly topics: readonly Topic[];
  readonly tools?: GroundingTool[];
  readonly usage?: LlmUsage;

  constructor(kind: FailureKind, init: FailureInit = {}) {
    super(`Gemini request failed: ${kind}${init.status ? ` (HTTP ${init.status})` : ''}`);
    this.name = 'GeminiFailure';
    this.kind = kind;
    this.status = init.status;
    this.retryDelayMs = init.retryDelayMs;
    this.detail = init.detail;
    this.topics = init.topics ?? [];
    this.tools = init.tools;
    this.usage = init.usage;
  }
}

/** Failures that say "not this model" rather than "not this request". */
export function isModelUnavailable(kind: FailureKind): boolean {
  return kind === 'model_missing' || kind === 'model_forbidden' || kind === 'quota_zero';
}

const BUSY = new Set<FailureKind>([
  'rate_limited',
  'quota_exhausted',
  'overloaded',
  'server',
  'gateway_timeout',
  'silent',
]);

/** The model is open to this key but cannot serve it now. Another may: load and quotas are per model. */
export function isModelBusy(kind: FailureKind): boolean {
  return BUSY.has(kind);
}

/* Reading the upstream body --------------------------------------------------------------------- */

interface UpstreamBody {
  message: string;
  statusName?: string;
  reasons: string[];
  quotaValues: string[];
  quotaIds: string[];
  retryDelayMs?: number;
}

type Node = Record<string, unknown>;

const asNode = (value: unknown): Node => (typeof value === 'object' && value !== null ? (value as Node) : {});
const asList = (value: unknown): Node[] => (Array.isArray(value) ? value.map(asNode) : []);
const asText = (value: unknown): string | undefined =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

function parseError(raw: string): Node | undefined {
  const start = raw.indexOf('{');
  if (start < 0) return undefined;
  try {
    const { error } = asNode(JSON.parse(raw.slice(start)));
    return error === undefined ? undefined : asNode(error);
  } catch {
    return undefined;
  }
}

/** "Please retry in 41.5s", also "1h2m3s" and "900ms": some answers name the delay in their text only. */
function delayInText(message: string): number | undefined {
  const found = /retry in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)(ms|s))?/i.exec(message);
  if (!found) return undefined;
  const [, hours = 0, minutes = 0, amount = 0, unit] = found;
  const ms =
    Number(hours) * 3_600_000 + Number(minutes) * 60_000 + Number(amount) * (unit === 'ms' ? 1 : 1000);
  return ms > 0 ? ms : undefined;
}

/**
 * `ApiError.message` is the JSON error body, sometimes after a `got status: ...` prefix. Streaming calls
 * get their error without a JSON content type, so the SDK wraps the body once more, as text.
 */
function readBody(raw: string): UpstreamBody {
  const body: UpstreamBody = { message: raw, reasons: [], quotaValues: [], quotaIds: [] };
  let error = parseError(raw);
  if (!error) return body;
  error = parseError(asText(error.message) ?? '') ?? error;
  body.message = asText(error.message) ?? raw;
  body.statusName = asText(error.status);
  for (const detail of asList(error.details)) {
    const type = asText(detail['@type']) ?? '';
    if (type.endsWith('ErrorInfo')) {
      const reason = asText(detail.reason);
      if (reason) body.reasons.push(reason);
    } else if (type.endsWith('QuotaFailure')) {
      for (const violation of asList(detail.violations)) {
        const value = asText(violation.quotaValue);
        if (value !== undefined) body.quotaValues.push(value);
        body.quotaIds.push(`${asText(violation.quotaId) ?? ''} ${asText(violation.quotaMetric) ?? ''}`);
      }
    } else if (type.endsWith('RetryInfo')) {
      const seconds = Number.parseFloat(asText(detail.retryDelay) ?? '');
      if (Number.isFinite(seconds)) body.retryDelayMs = seconds * 1000;
    }
  }
  body.retryDelayMs ??= delayInText(body.message);
  return body;
}

function summarize(message: string): string {
  const compact = message
    .replace(/\s+/g, ' ')
    // links, long quoted values and base64 runs are request content being echoed back
    .replace(/https?:\/\/[^\s"']+/g, '<url>')
    .replace(/"[^"]{40,}"/g, '"…"')
    .replace(/[A-Za-z0-9+/=_-]{60,}/g, '…');
  return clip(redactText(compact), 300);
}

const KEY_REASONS = new Set([
  'API_KEY_INVALID',
  'API_KEY_SERVICE_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED',
  'API_KEY_IP_ADDRESS_BLOCKED',
  'SERVICE_DISABLED',
  'BILLING_DISABLED',
  'CONSUMER_SUSPENDED',
  'CONSUMER_INVALID',
]);
/** The key or the account behind it is refused, whatever the status: 403, or 429 for unpaid bills. */
const ACCOUNT_WORDS =
  /api key (not valid|expired)|reported as leaked|unregistered callers|has been (suspended|denied access)|credits? (is|are|have been) depleted|spend(ing)? cap/i;

const TOPICS: Record<Topic, RegExp> = {
  urlContext: /url[ _]?context|url_retrieval/i,
  googleSearch:
    /google[ _]?search|search[ _]?grounding|grounding[ _]?with[ _]?search|search[ _-]as[ _-](a[ _-])?tool/i,
  grounding: /grounding|\btools?\b[^.]*\b(not supported|unsupported|not enabled|not available)/i,
  json: /response[ _]?mime|application\/json|response[ _]?(json[ _]?)?schema/i,
  schema: /schema|too many states|too complex|nesting depth/i,
  media: /file[ _]?uri|file[ _]?data|video|youtube|mime[ _]?type/i,
  perModel: /per_?model/i,
  // a bare 400 names nothing: a schema the server cannot compile is often reported like this
  unspecified: /^request contains an invalid argument\.?$/i,
};

const topicsOf = (text: string) =>
  (Object.keys(TOPICS) as Topic[]).filter((topic) => TOPICS[topic].test(text));

function fromStatus(status: number, body: UpstreamBody): FailureKind {
  const { message, statusName, reasons, quotaValues, quotaIds } = body;
  if (reasons.some((r) => KEY_REASONS.has(r)) || ACCOUNT_WORDS.test(message)) return 'auth';
  if (status === 401 || status === 402) return 'auth';
  if (status === 403) return 'model_forbidden';
  if (status === 404) return 'model_missing';
  if (status === 429) {
    if (quotaValues.includes('0') || /\blimit:\s*0(?![.\d])/.test(message)) return 'quota_zero';
    return quotaIds.some((id) => /per_?day/i.test(id)) ? 'quota_exhausted' : 'rate_limited';
  }
  // 499: cancelled on their side, not by us
  if (status === 408 || status === 499 || status === 504) return 'gateway_timeout';
  if (status === 503 || statusName === 'UNAVAILABLE' || /overloaded/i.test(message)) return 'overloaded';
  if (status >= 500) return 'server';
  return 'bad_request';
}

const NETWORK_WORDS =
  /fetch failed|\bterminated\b|other side closed|socket hang up|network|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|Incomplete JSON segment|exception parsing stream chunk|Response body is empty/i;

function isNetworkError(err: Error): boolean {
  const code = asText(asNode(err.cause).code) ?? '';
  // only messages fetch and the SDK produce: any other TypeError is a bug and must not be retried
  return err.name === 'AbortError' || NETWORK_WORDS.test(err.message) || /^(ECONN|UND_ERR|EAI_)/.test(code);
}

export function classify(err: unknown): Failure {
  if (err instanceof Failure) return err;
  if (err instanceof ApiError || (err instanceof Error && err.name === 'ApiError' && 'status' in err)) {
    const status = Number((err as { status: unknown }).status);
    const body = readBody(err.message);
    const topics = topicsOf([body.message, ...body.quotaIds].join(' '));
    if (status === 429 && body.quotaIds.length === 0 && body.retryDelayMs === undefined) {
      topics.push('unspecified');
    }
    return new Failure(fromStatus(status, body), {
      status,
      retryDelayMs: body.retryDelayMs,
      detail: summarize(body.message),
      topics,
    });
  }
  if (err instanceof Error && isNetworkError(err)) return new Failure('network');
  return new Failure('unknown', { detail: err instanceof Error ? summarize(err.message) : undefined });
}

export interface RequestTraits {
  grounding: GroundingTool[];
  media: boolean;
  /** A response schema or function declarations were sent. */
  schema: boolean;
  /** The model has answered before, so a refusal is about what this request adds. */
  modelKnownGood: boolean;
  /** And even with that, so it is open to this key. */
  extrasKnownGood: boolean;
}

/** Re-reads a generic failure in the light of the features the request used. */
export function attribute(failure: Failure, traits: RequestTraits): Failure {
  const { kind, status, detail, topics } = failure;
  // Google's own search tools need billing. Without it the answer is that a quota is used up, not which one.
  const unpaid =
    kind === 'rate_limited' &&
    topics.includes('unspecified') &&
    !traits.extrasKnownGood &&
    traits.grounding.some((tool) => tool !== 'urlContext');
  const refused = unpaid || (isModelUnavailable(kind) && kind !== 'model_missing');
  const rejected = kind === 'bad_request';
  const as = (next: FailureKind, tools?: GroundingTool[]) =>
    new Failure(next, { status, detail, topics, tools });

  if (traits.grounding.length > 0) {
    const named = traits.grounding.filter((tool) => topics.includes(tool));
    // structured output together with a tool is a preview feature: a complaint about JSON is about that
    if (rejected && traits.schema && topics.includes('json')) return as('unsupported');
    const exhausted = kind === 'quota_exhausted';
    const blamesTools =
      (named.length > 0 || topics.includes('grounding')) && (rejected || refused || exhausted);
    // its own quota runs out for a model that works without them as well
    const isAboutTools = refused || (exhausted && !topics.includes('perModel'));
    if (blamesTools || (isAboutTools && traits.modelKnownGood)) {
      return as('grounding', named.length > 0 ? named : traits.grounding);
    }
    // or it was the model after all: another one will tell
    if (unpaid) return as('model_forbidden');
  }
  if (traits.media && ((rejected && topics.includes('media')) || (refused && traits.modelKnownGood))) {
    return as('unsupported');
  }
  if (rejected && traits.schema && (topics.includes('schema') || topics.includes('unspecified'))) {
    return as('schema_rejected');
  }
  return failure;
}

/* Public errors --------------------------------------------------------------------------------- */

/**
 * Travelers read the texts of `rate_limited` and `upstream` errors as they stand here, so they say what
 * to do, and who has to do it. What exactly the service objected to is in the log.
 */
const PUBLIC: Record<FailureKind, [LlmErrorCode, string, boolean]> = {
  model_missing: [
    'upstream',
    'No AI model is available to this site. The site owner needs to check its setup.',
    false,
  ],
  model_forbidden: [
    'upstream',
    'This site may not use the AI model. The site owner needs to check its setup.',
    false,
  ],
  quota_zero: [
    'rate_limited',
    'The AI plan of this site does not cover this. The site owner needs to check it.',
    false,
  ],
  quota_exhausted: [
    'rate_limited',
    'This site has used up its AI allowance for today. Please try again tomorrow.',
    false,
  ],
  rate_limited: [
    'rate_limited',
    'The AI service is getting too many requests from this site. Please try again in a minute.',
    true,
  ],
  overloaded: ['overloaded', 'The AI model is overloaded.', true],
  server: ['upstream', 'The AI service had a problem. Please try again.', true],
  gateway_timeout: ['timeout', 'The AI service did not answer in time.', true],
  silent: ['timeout', 'The AI service did not answer in time.', true],
  network: ['upstream', 'The AI service could not be reached. Please try again.', true],
  auth: [
    'upstream',
    'The AI service did not accept the key or the billing of this site. The site owner needs to check them.',
    false,
  ],
  bad_request: ['upstream', 'The AI service could not handle this request.', false],
  schema_rejected: ['upstream', 'The AI service could not handle this request.', false],
  grounding: ['grounding_unavailable', 'Live grounding is not available with this AI setup.', false],
  unsupported: ['unsupported', 'The AI model cannot handle this kind of request.', false],
  safety: ['safety_blocked', 'The AI model declined this request because of its content filters.', false],
  empty: ['upstream', 'The AI gave no answer. Please try again.', true],
  out_of_tokens: ['upstream', 'The answer got too long to finish. Try asking for less at once.', false],
  truncated: ['upstream', 'The AI answer was cut off. Please try again.', true],
  bad_reply: ['upstream', 'The AI could not finish its answer. Please try again.', true],
  aborted: ['aborted', 'The request was cancelled.', false],
  timeout: ['timeout', 'The AI model did not answer in time.', true],
  unknown: ['upstream', 'The AI service returned an error.', false],
};

/**
 * What to report when every model failed: the failure that leaves most hope, and of equals the first.
 * "Overloaded, try again" must not be hidden behind a fallback model that this key may never use.
 */
export function worthReporting(known: Failure | undefined, failure: Failure): Failure {
  const hope = ({ kind }: Failure) => (PUBLIC[kind][2] ? 2 : Number(isModelBusy(kind)));
  return known && hope(known) >= hope(failure) ? known : failure;
}

export function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  const failure = classify(err);
  const [code, message, retryable] = PUBLIC[failure.kind];
  // no `cause`: the upstream error holds the raw body, and errors get logged with their causes
  return new LlmError(code, message, { retryable, status: failure.status, publicMessage: message });
}

export function requestedTools(grounding: LlmGrounding | undefined): GroundingTool[] {
  return (['googleSearch', 'urlContext'] as const).filter((tool) => Boolean(grounding?.[tool]));
}
