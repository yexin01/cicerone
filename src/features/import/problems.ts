/** Why something could not be imported, and what the traveler can do instead. */

import { isApiError } from '../../lib/api/errors.ts';
import { waitLabel } from '../../lib/trip/labels.ts';
import { AttachmentError } from './attachments.ts';
import { platformNote } from './platforms.ts';

/** `paste`: put text in the box. `screenshot`: pick a picture. */
export type ProblemAction = 'retry' | 'paste' | 'screenshot' | 'signin';

export interface Problem {
  title: string;
  message: string;
  actions: ProblemAction[];
  /** Seconds to wait before trying again. */
  wait?: number;
}

export interface ProblemContext {
  kind: 'link' | 'text' | 'file' | 'image';
  /** For links: where it pointed, to say what works for that site. */
  url?: string;
  online?: boolean;
}

export function describeProblem(error: unknown, { kind, url, online = true }: ProblemContext): Problem {
  if (error instanceof AttachmentError) {
    return { title: 'That file cannot be used', message: error.message, actions: [] };
  }
  const instead: ProblemAction[] = kind === 'link' ? ['paste', 'screenshot'] : [];
  if (!isApiError(error)) {
    return { title: 'Something went wrong in the app', message: 'Try again.', actions: ['retry'] };
  }
  const site = url ? platformNote(url) : null;
  const make = (title: string, message: string, ...actions: ProblemAction[]): Problem => ({
    title,
    message: site && !message.includes(site.message) ? `${message} ${site.message}` : message,
    actions,
    ...(error.retryAfterSeconds === undefined ? {} : { wait: error.retryAfterSeconds }),
  });

  switch (error.code) {
    case 'blocked_url':
      return make(
        'That address cannot be opened',
        'Only public web pages can be read. Paste its text or add a screenshot instead.',
        ...instead,
      );
    case 'bad_request':
      return make('That could not be read', error.message, ...instead);
    case 'too_large':
      return make(
        'That is too much in one go',
        error.message,
        ...(kind === 'link' ? instead : (['paste'] as const)),
      );
    case 'rate_limited':
      // our own limit comes with a time; the AI service's may be used up for the day, and its message says so
      return error.retryAfterSeconds === undefined
        ? make('The limit is reached for now', error.message, 'retry')
        : make(
            'Too many imports for the moment',
            `Try again in ${waitLabel(error.retryAfterSeconds)}.`,
            'retry',
          );
    case 'llm_not_configured':
      return {
        title: 'Reading this needs the AI model',
        message:
          'No AI model is set up here. Google Maps links and map files (KML, GPX, GeoJSON, Takeout) still work.',
        actions: [],
      };
    case 'timeout':
      return make('That took too long', error.message, 'retry', ...instead);
    case 'upstream_error':
      return make('That could not be fetched', error.message, 'retry', ...instead);
    case 'provider_unavailable':
      return make('The service is unavailable right now', error.message, 'retry');
    case 'invalid_model_output':
      return make('The answer came back unreadable', 'Trying again usually works.', 'retry');
    case 'invalid_response':
      return make('The answer could not be read', error.message, 'retry');
    case 'network':
      return online
        ? make('Could not reach the server', 'Check your connection, then try again.', 'retry')
        : make('You are offline', 'Nothing was sent. Try again when you are connected.', 'retry');
    case 'unauthorized':
      return make('Sign in to import', error.message, 'signin', 'retry');
    case 'not_found':
      return make('That could not be found', error.message, ...instead);
    default:
      return make('Something went wrong on the server', error.message, 'retry');
  }
}
