import type { Http } from '../lib/http.ts';
import type { Cache, Env, Logger } from '../types.ts';

/** What every provider factory receives. */
export interface ProviderContext {
  env: Env;
  cache: Cache;
  logger: Logger;
  http: Http;
  /** Same clock as `AppDeps.now`, so tests can pin it. */
  now: () => Date;
}
