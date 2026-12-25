/** Wikipedia and Wikivoyage. Not implemented yet. */
import type { KnowledgeProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createWikimediaKnowledge(_ctx: ProviderContext): KnowledgeProvider {
  return {
    summary: () => unavailable('knowledge'),
    search: () => unavailable('knowledge'),
    travelGuide: () => unavailable('knowledge'),
  };
}
