/** Request validation at the boundary. Failures are `400 ApiErrorBody`. */
import { zValidator } from '@hono/zod-validator';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { AppError, describeIssues, errorResponse } from './errors.ts';

const JSON_TYPE = /^application\/([\w.-]+\+)?json\s*(;|$)/i;

/*
 * The body limit bounds bytes, not work: a few megabytes can hold a million tiny values, which
 * schema validation and the trip engine then walk. A long, rich trip has a few tens of thousands.
 */
export const BODY_SHAPE = { values: 150_000, arrayLength: 5_000, depth: 40 };

/** Whether parsed JSON is small enough to work on. Iterative, so that depth cannot overflow it. */
export function fitsShape(body: unknown, limits = BODY_SHAPE): boolean {
  const open: [value: object, depth: number][] = [];
  let values = 0;
  const visit = (value: unknown, depth: number) => {
    values += 1;
    if (typeof value === 'object' && value !== null) open.push([value, depth]);
  };
  visit(body, 1);
  for (let next = open.pop(); next; next = open.pop()) {
    const [value, depth] = next;
    if (depth > limits.depth || (Array.isArray(value) && value.length > limits.arrayLength)) return false;
    for (const child of Object.values(value)) visit(child, depth + 1);
    if (values > limits.values) return false;
  }
  return true;
}

/** `c.req.valid('json')` is the parsed output of `schema`. */
export function jsonBody<T extends z.ZodType>(schema: T) {
  const validate = zValidator('json', schema, (result, c) =>
    result.success
      ? undefined
      : errorResponse(c, new AppError('bad_request', describeIssues(result.error as unknown as z.ZodError))),
  );
  const middleware: typeof validate = async (c, next) => {
    // without this, a wrong content type would be validated as an empty object
    if (!JSON_TYPE.test(c.req.header('content-type') ?? '')) {
      return errorResponse(c, new AppError('bad_request', 'Send the request body as application/json.'));
    }
    try {
      // parsed once: the validator reads the same cached object
      const body: unknown = await c.req.json().catch(() => undefined);
      if (!fitsShape(body)) {
        return errorResponse(c, new AppError('too_large', 'This request holds too much data to process.'));
      }
      return await validate(c, next);
    } catch (err) {
      if (!(err instanceof HTTPException)) throw err;
      return errorResponse(c, new AppError('bad_request', 'The request body is not valid JSON.'));
    }
  };
  return middleware;
}

/** Sends `data` once it matches the response contract. A mismatch is a bug on our side. */
export function jsonReply<T extends z.ZodType>(c: Context, schema: T, data: z.input<T>) {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError('internal', 'Something went wrong on our side.', { cause: parsed.error });
  }
  return c.json(parsed.data as object);
}

// `?lat=` must mean "no latitude", not the number 0 that coercion would make of it
const dropEmpty = (value: unknown) =>
  Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== ''));

/** `c.req.valid('query')` is the parsed output of `schema`. */
export function queryParams<T extends z.ZodType>(schema: T) {
  return zValidator('query', z.preprocess(dropEmpty, schema), (result, c) =>
    result.success
      ? undefined
      : errorResponse(c, new AppError('bad_request', describeIssues(result.error as z.ZodError))),
  );
}
