import { allMockHandlers } from '../../agent/mockRegistry.ts';
import type { LlmProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createGeminiProvider } from './gemini.ts';
import { createMockLlm } from './mock.ts';

export function createLlmProvider(ctx: ProviderContext): LlmProvider | null {
  if (ctx.env.mock) {
    // a short pause per chunk makes streaming visible in the demo
    return createMockLlm(allMockHandlers, { delayMs: ctx.env.nodeEnv === 'test' ? 0 : 15 });
  }
  return ctx.env.geminiApiKey ? createGeminiProvider(ctx) : null;
}
