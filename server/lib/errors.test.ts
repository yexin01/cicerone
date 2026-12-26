import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toLlmError } from '../providers/llm/errors.ts';
import { LlmError, WebFetchError } from '../types.ts';
import { AppError, errorBody, toAppError } from './errors.ts';

describe('toAppError', () => {
  it.each([
    ['not_configured', 'llm_not_configured', 503],
    ['rate_limited', 'rate_limited', 429],
    ['overloaded', 'provider_unavailable', 503],
    ['invalid_output', 'invalid_model_output', 502],
    ['safety_blocked', 'bad_request', 400],
    ['grounding_unavailable', 'provider_unavailable', 503],
    ['unsupported', 'provider_unavailable', 503],
    ['aborted', 'aborted', 499],
    ['timeout', 'timeout', 504],
    ['upstream', 'upstream_error', 502],
  ] as const)('maps LlmError %s', (from, code, status) => {
    const error = toAppError(new LlmError(from, 'raw text with key=abc'));
    expect(error).toMatchObject({ code, status });
    expect(error.message).not.toContain('key=abc');
  });

  it.each([
    [400, 'API key not valid. Please pass a valid API key.', 'did not accept the key or the billing'],
    [429, 'Quota exceeded for metric x, limit: 0', 'plan of this site does not cover this'],
    [429, 'Quota exceeded for metric x. Please retry in 31s.', 'try again in a minute'],
    [500, 'Internal error', 'had a problem'],
    [404, 'models/x is not found', 'No AI model is available'],
  ])('says what to do when the AI service answers %i "%s"', (status, message, said) => {
    const upstream = Object.assign(new Error(JSON.stringify({ error: { message } })), {
      name: 'ApiError',
      status,
    });
    const error = toAppError(toLlmError(upstream));
    expect(error.message).toContain(said);
    expect(error.message).not.toContain(message);
  });

  it.each([
    ['blocked_url', 'blocked_url'],
    ['not_found', 'not_found'],
    ['too_large', 'too_large'],
    ['timeout', 'timeout'],
    ['unsupported', 'bad_request'],
    ['upstream', 'upstream_error'],
  ] as const)('maps WebFetchError %s', (from, code) => {
    expect(toAppError(new WebFetchError(from, 'x')).code).toBe(code);
  });

  it('describes validation errors', () => {
    const error = toAppError(z.object({ name: z.string() }).safeParse({}).error);
    expect(error).toMatchObject({ code: 'bad_request', status: 400 });
    expect(error.message).toContain('name');
  });

  it('recognises aborts and timeouts', () => {
    expect(toAppError(new DOMException('stop', 'AbortError')).code).toBe('aborted');
    expect(toAppError(new DOMException('slow', 'TimeoutError')).code).toBe('timeout');
  });

  it('never repeats the message of an unknown error', () => {
    for (const thrown of [new Error('password=hunter2'), 'hunter2', undefined]) {
      const error = toAppError(thrown);
      expect(error.code).toBe('internal');
      expect(JSON.stringify(errorBody(error))).not.toContain('hunter2');
    }
  });

  it('keeps an AppError and its details', () => {
    const error = new AppError('rate_limited', 'Slow down', { details: { service: 'x' } });
    expect(toAppError(error)).toBe(error);
    expect(errorBody(error)).toEqual({
      error: { code: 'rate_limited', message: 'Slow down', retryable: true, details: { service: 'x' } },
    });
  });
});
