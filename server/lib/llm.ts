import type { AppDeps, LlmProvider } from '../types.ts';
import { AppError } from './errors.ts';

/** The configured model, or a `503 llm_not_configured` error. */
export function requireLlm(deps: Pick<AppDeps, 'llm'>): LlmProvider {
  if (deps.llm) return deps.llm;
  throw new AppError(
    'llm_not_configured',
    'No AI model is configured. Set GEMINI_API_KEY on the server, or run it in demo mode.',
  );
}
