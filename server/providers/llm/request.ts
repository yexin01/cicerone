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
    ...(req.media ?? []).map(({ fileUri, mimeType, seconds }) => ({
      fileData: mimeType ? { fileUri, mimeType } : { fileUri },
      ...(seconds ? { videoMetadata: { endOffset: `${seconds}s` } } : {}),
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

/** One message of a conversation and the model that wrote it, if one of ours did. */
export interface Said {
  content: Content;
  by?: string;
}

/** What the API takes in place of a signature for a call that the model it goes to did not make. */
const NO_SIGNATURE = 'skip_thought_signature_validator';

/**
 * The conversation as `model` gets it. Its own replies go back exactly as received. Those of another model
 * lose their thought signatures, which only mean something to the one that wrote them.
 */
export function historyFor(model: string, said: readonly Said[]): Content[] {
  return said.map(({ content, by }) => {
    if (by === undefined || by === model) return content;
    let isFirstCall = true;
    const parts = (content.parts ?? []).flatMap(({ thoughtSignature: _theirs, ...part }) => {
      if (part.thought || part.text === '') return [];
      // of calls made side by side, only the first one is signed
      const needsOne = Boolean(part.functionCall) && isFirstCall;
      if (part.functionCall) isFirstCall = false;
      return [needsOne ? { ...part, thoughtSignature: NO_SIGNATURE } : part];
    });
    return { ...content, parts };
  });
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
  const tools: Tool[] = [];
  if (grounding.googleSearch) tools.push({ googleSearch: {} });
  if (grounding.urlContext) tools.push({ urlContext: {} });

  const { languageCode } = grounding;
  return tools.length > 0 && languageCode
    ? { tools, toolConfig: { retrievalConfig: { languageCode } } }
    : { tools };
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
