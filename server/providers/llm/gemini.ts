/** Gemini provider. Not implemented yet: `null` makes LLM endpoints answer `llm_not_configured`. */
import type { LlmProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

export function createGeminiProvider(_ctx: ProviderContext): LlmProvider | null {
  return null;
}
