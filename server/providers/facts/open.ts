/** Bundled country facts, public holidays and FX rates. Not implemented yet. */
import type { FactsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createOpenFacts(_ctx: ProviderContext): FactsProvider {
  return {
    country: () => unavailable('facts'),
    findCountry: () => unavailable('facts'),
    holidays: () => unavailable('facts'),
    fx: () => unavailable('facts'),
  };
}
