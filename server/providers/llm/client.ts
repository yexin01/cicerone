/** The only place that talks to the `@google/genai` SDK client. */
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type ListModelsParameters,
  type Model,
} from '@google/genai';

/** The SDK methods the provider calls: the seam tests replace. */
export interface GeminiClientLike {
  models: {
    generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
    generateContentStream(params: GenerateContentParameters): Promise<AsyncIterable<GenerateContentResponse>>;
    list(params?: ListModelsParameters): Promise<AsyncIterable<Model>>;
  };
}

/**
 * The Developer API client. SDK retries stay off (no `retryOptions`): retries, timeouts and model
 * fallback are decided by the provider, which knows whether output has already reached the caller.
 */
export function createGenAiClient(apiKey: string): GeminiClientLike {
  // explicit `vertexai: false` so that GOOGLE_GENAI_USE_VERTEXAI in the environment cannot redirect us
  return new GoogleGenAI({ apiKey, vertexai: false, apiVersion: 'v1' });
}
