/** Demo web search: stable, obviously fake results. */
import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

export function createMockSearch(_ctx?: ProviderContext): WebSearchProvider {
  return {
    id: 'mock',
    search({ query, maxResults = 5 }) {
      const topic = query.trim().slice(0, 120);
      const results = ['Opening times', 'Local guide', 'What is on', 'Travel tips', 'Recent news'].map(
        (kind, i) => ({
          title: `${kind}: ${topic} (demo)`,
          url: `https://example.com/search/${i + 1}?q=${encodeURIComponent(topic)}`,
          snippet: `Demo snippet about ${topic}. No real web search was run.`,
          siteName: 'Example',
          publishedAt: '2027-02-28',
        }),
      );
      return Promise.resolve(results.slice(0, maxResults));
    },
  };
}
