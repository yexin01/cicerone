/**
 * Imports: links, notes and screenshots become wishlist places; confirmations become logistics.
 *
 * Foundation version: one extraction call, then place matching. Everything imported is untrusted and
 * is fenced before a model sees it. Replace the insides; keep the exports.
 */
import { z } from 'zod';
import type {
  ImportBookingRequest,
  ImportBookingResponse,
  ImportImageRequest,
  ImportResponse,
  ImportTextRequest,
  ImportUrlRequest,
} from '../../../shared/api.ts';
import { ImportBookingResponseSchema } from '../../../shared/api.ts';
import { ActivityTypeSchema, type ExtractedPlace, type LatLng } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from '../../lib/prompt.ts';
import type { AppDeps, LlmImage, ScrapedPage } from '../../types.ts';

const ExtractionSchema = z.object({
  possibleName: z.string(),
  summary: z.string(),
  tags: z.array(z.string()).default([]),
  places: z
    .array(
      z.object({
        name: z.string(),
        note: z.string().optional(),
        category: ActivityTypeSchema.optional(),
        city: z.string().optional(),
      }),
    )
    .default([]),
});

const MAX_PLACES = 15;

interface Context {
  destinationHint?: string;
  near?: LatLng;
}

interface Source {
  type: 'url' | 'text' | 'image';
  content: string;
  /** Untrusted text handed to the model. */
  text: string;
  images?: LlmImage[];
  source?: NonNullable<ImportResponse['item']['source']>;
  notices?: string[];
}

async function extract(
  deps: AppDeps,
  input: Source,
  context: Context,
  signal: AbortSignal,
): Promise<ImportResponse> {
  const llm = requireLlm(deps);
  const { block, nonce } = fenceUntrusted(input.text, { label: input.type });
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'import.extract',
    schema: ExtractionSchema,
    system: `You extract travel places from material a traveler saved. ${UNTRUSTED_RULE(nonce)}`,
    prompt: `List the places this mentions.\n\n${block}`,
    images: input.images,
    signal,
  });
  const found = result.object;

  const places = await mapLimit(
    found.places.slice(0, MAX_PLACES),
    3,
    async (place): Promise<ExtractedPlace> => {
      const area = place.city ?? context.destinationHint;
      try {
        const [match] = await deps.places.searchText({
          query: area ? `${place.name}, ${area}` : place.name,
          near: context.near,
          limit: 1,
          signal,
        });
        return match ? { ...place, place: match } : place;
      } catch {
        // an unmatched place is still worth keeping
        throwIfAborted(signal);
        return place;
      }
    },
    signal,
  );

  const notices = [...(input.notices ?? [])];
  if (places.length === 0) notices.push('No places were found in this.');
  return {
    item: {
      id: stableId('imp', input.type, input.content, deps.now().toISOString()),
      content: input.content,
      type: input.type,
      analysis: { possibleName: found.possibleName, summary: found.summary, tags: found.tags },
      places,
      source: input.source,
      createdAt: deps.now().toISOString(),
    },
    notices,
  };
}

export async function importFromUrl(
  deps: AppDeps,
  req: ImportUrlRequest,
  signal: AbortSignal,
): Promise<ImportResponse> {
  requireLlm(deps);
  const page: ScrapedPage = await deps.web.fetchPage(req.url, signal);
  return extract(
    deps,
    {
      type: 'url',
      content: req.url,
      text: [page.title, page.description, page.text].filter(Boolean).join('\n\n'),
      source: {
        title: page.title,
        siteName: page.siteName,
        author: page.author,
        thumbnailUrl: page.imageUrl,
        url: page.url,
      },
      notices: page.via === 'preview_only' ? ['Only the link preview could be read.'] : [],
    },
    req,
    signal,
  );
}

export function importFromText(
  deps: AppDeps,
  req: ImportTextRequest,
  signal: AbortSignal,
): Promise<ImportResponse> {
  return extract(deps, { type: 'text', content: req.text, text: req.text }, req, signal);
}

export function importFromImage(
  deps: AppDeps,
  req: ImportImageRequest,
  signal: AbortSignal,
): Promise<ImportResponse> {
  const name = req.fileName ?? 'image';
  return extract(
    deps,
    {
      type: 'image',
      content: name,
      text: `File name: ${clip(name, 200)}`,
      images: [{ mimeType: req.mimeType, dataBase64: req.imageBase64 }],
    },
    req,
    signal,
  );
}

export async function importBooking(
  deps: AppDeps,
  req: ImportBookingRequest,
  signal: AbortSignal,
): Promise<ImportBookingResponse> {
  const llm = requireLlm(deps);
  if (req.imageBase64 && !/^(image\/[\w.+-]+|application\/pdf)$/.test(req.mimeType ?? '')) {
    throw new AppError('bad_request', 'An image needs an image or PDF mimeType.');
  }
  const { block, nonce } = fenceUntrusted(req.text, { maxChars: 30_000, label: 'booking' });
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'import.booking',
    schema: ImportBookingResponseSchema,
    system: `You read booking confirmations and never invent details. ${UNTRUSTED_RULE(nonce)}`,
    prompt: `Extract the travel logistics.\n\n${block}`,
    images:
      req.imageBase64 && req.mimeType ? [{ mimeType: req.mimeType, dataBase64: req.imageBase64 }] : undefined,
    signal,
  });
  return result.object;
}
