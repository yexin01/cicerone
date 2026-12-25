import type { KnowledgeProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createMockKnowledge } from './mock.ts';
import { createWikimediaKnowledge } from './wikimedia.ts';

export function createKnowledgeProvider(ctx: ProviderContext): KnowledgeProvider {
  return ctx.env.mock ? createMockKnowledge(ctx) : createWikimediaKnowledge(ctx);
}
