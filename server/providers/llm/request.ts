/** Turns a provider request into Gemini `contents`, tools and config. */
import {
  type Content,
  type GenerateContentConfig,
  type Part,
  type Tool,
  type ToolConfig,
} from '@google/genai';
import { LlmError, type LlmBaseRequest, type LlmImage, type LlmMessage, type LlmTier } from '../../types.ts';
import { acceptsTemperature, apiVersionFor, supportsRemoteMedia, thinkingLevelFor } from './models.ts';

const imagePart = ({ mimeType, dataBase64 }: LlmImage): Part => ({
  inlineData: { mimeType, data: dataBase64 },
});

/** Consecutive turns of one role are merged and empty ones dropped: the API accepts neither. */
export function toContents(req: Pick<LlmBaseRequest, 'prompt' | 'messages' | 'images' | 'media'>): Content[] {
  const messages: LlmMessage[] = req.messages ?? [{ role: 'user', text: req.prompt ?? '' }];
  const attachments: Part[] = [
    ...(req.images ?? []).map(imagePart),
    ...(req.media ?? []).map(({ fileUri, mimeType }) => ({
      fileData: mimeType ? { fileUri, mimeType } : { fileUri },
    })),
  ];
  const lastUser = messages.findLastIndex((m) => m.role === 'user');

  const contents: Content[] = [];
  messages.forEach((message, index) => {
    const parts: Part[] = [
      ...(message.images ?? []).map(imagePart),
      ...(index === lastUser ? attachments : []),
      ...(message.text ? [{ text: message.text }] : []),
    ];
    if (parts.length === 0) return;
    const previous = contents.at(-1);
    if (previous?.role === message.role) previous.parts?.push(...parts);
    else contents.push({ role: message.role, parts });
  });

  if (contents.at(-1)?.role !== 'user') {
    throw new LlmError('unsupported', 'The request must end with a user message.');
  }
  return contents;
}

export function assertMedia(req: Pick<LlmBaseRequest, 'media'>, model: string): void {
  if (req.media?.length && !supportsRemoteMedia(model)) {
    throw new LlmError('unsupported', 'The AI model cannot read remote media.');
  }
}

export function groundingTools(req: Pick<LlmBaseRequest, 'grounding'>): {
  tools: Tool[];
  toolConfig?: ToolConfig;
} {
  const grounding = req.grounding;
  if (!grounding) return { tools: [] };
  const near = typeof grounding.googleMaps === 'object' ? grounding.googleMaps.near : undefined;
  const tools: Tool[] = [];
  if (grounding.googleSearch) tools.push({ googleSearch: {} });
  if (grounding.googleMaps) tools.push({ googleMaps: {} });
  if (grounding.urlContext) tools.push({ urlContext: {} });

  const retrievalConfig = {
    ...(near ? { latLng: { latitude: near.lat, longitude: near.lng } } : {}),
    ...(grounding.languageCode ? { languageCode: grounding.languageCode } : {}),
  };
  const located = tools.length > 0 && Object.keys(retrievalConfig).length > 0;
  return { tools, toolConfig: located ? { retrievalConfig } : undefined };
}

/** The settings every request shares; callers add tools, schema and the abort signal. */
export function baseConfig(
  req: Pick<LlmBaseRequest, 'system' | 'temperature' | 'maxOutputTokens' | 'thinking' | 'media'> & {
    tier: LlmTier;
  },
  model: string,
  previewFeature = false,
): GenerateContentConfig {
  const level = thinkingLevelFor(model, req.tier, req.thinking);
  // reading a video by its link is documented as a preview as well
  const apiVersion = apiVersionFor(model, previewFeature || Boolean(req.media?.length));
  return {
    ...(req.system ? { systemInstruction: req.system } : {}),
    ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
    ...(req.temperature !== undefined && acceptsTemperature(model) ? { temperature: req.temperature } : {}),
    ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
    // the client is pinned to `v1`; only the exceptions say otherwise
    ...(apiVersion === 'v1' ? {} : { httpOptions: { apiVersion } }),
  };
}
