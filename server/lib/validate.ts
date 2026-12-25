/** Request validation at the boundary. Failures are `400 ApiErrorBody`. */
import { zValidator } from '@hono/zod-validator';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { AppError, describeIssues, errorResponse } from './errors.ts';

const JSON_TYPE = /^application\/([\w.-]+\+)?json\s*(;|$)/i;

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
