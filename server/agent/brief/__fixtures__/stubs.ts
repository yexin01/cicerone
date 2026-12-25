/** A recording LLM that answers whatever a test says, without any validation of its own. */
import type { LlmBaseRequest, LlmObjectRequest, LlmProvider, LlmTextResult } from '../../../types.ts';

export interface StubHandlers {
  /** The object for a `generateObject` call; throw to fail it. */
  object?: (req: LlmObjectRequest<unknown>) => unknown;
  text?: (req: LlmBaseRequest) => Partial<LlmTextResult> | Promise<Partial<LlmTextResult>>;
}

export const GROUNDED: Pick<LlmTextResult, 'text' | 'sources' | 'searchQueries' | 'searchEntryPointHtml'> = {
  // whitespace, markdown and markup must all survive
  text: '  **Closed:** the Pantheon on 4 May <b>2027</b>. See https://news.example/strike\n\n- Strike: 7 May.  \n',
  sources: [
    {
      title: 'news.example',
      url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc',
      domain: 'news.example',
      kind: 'web',
    },
    { title: 'Second', url: 'https://two.example/a', kind: 'web' },
  ],
  searchQueries: ['rome closures may 2027', 'rome strike may 2027'],
  searchEntryPointHtml: '<style>.a{}</style><div class="a">suggestions &amp; more</div>',
};

export function stubLlm(handlers: StubHandlers = {}) {
  const objects: LlmObjectRequest<unknown>[] = [];
  const texts: LlmBaseRequest[] = [];
  const unused = () => {
    throw new Error('not used by the brief');
  };
  const llm: LlmProvider = {
    id: 'mock',
    async generateText(req) {
      texts.push(req);
      const answer = (await handlers.text?.(req)) ?? GROUNDED;
      return { text: '', sources: [], places: [], model: 'stub', ...answer };
    },
    async generateObject<T>(req: LlmObjectRequest<T>) {
      objects.push(req);
      const object = (await handlers.object?.(req)) ?? { summary: 'A fine place to visit.' };
      return { object: object as T, rawText: '', sources: [], places: [], model: 'stub' };
    },
    streamText: unused,
    runAgent: unused,
    describe: () => Promise.resolve({ smart: 'stub', fast: 'stub' }),
  };
  return { llm, objects, texts };
}
