import { AppError } from '../lib/errors.ts';

/** Body of a provider method that has no implementation yet. */
export function unavailable(family: string): Promise<never> {
  return Promise.reject(new AppError('provider_unavailable', `${family} provider is not available yet`));
}
