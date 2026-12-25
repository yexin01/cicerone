/** `guide`: the relevant Wikivoyage sections for the destination, as untrusted reference text. */
import { z } from 'zod';
import { isSafeHttpUrl } from '../../../../shared/links.ts';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from '../../../lib/prompt.ts';
import { oneLine, words } from '../text.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';

const Parameters = z.object({
  topic: z.string().trim().min(1).max(100).describe('e.g. getting around, safety, food, etiquette'),
  destination: z.string().trim().min(1).max(100).optional().describe('Only when no trip is open'),
});

const SECTION_CHARS = 2_200;

/** Words a traveler uses for the standard Wikivoyage headings. */
const HEADINGS: Record<string, string> = {
  'get around': 'transport transit metro subway bus tram taxi getting move bike',
  'get in': 'airport arrive arrival flight train station',
  eat: 'food restaurant dinner lunch dish cuisine tipping',
  drink: 'bar nightlife wine beer coffee',
  'stay safe': 'safe safety scam crime pickpocket danger emergency',
  respect: 'etiquette custom manner dress respect greeting tipping',
  see: 'sight attraction museum monument see',
  do: 'activity event festival do',
  buy: 'shopping market money cash card price',
  sleep: 'hotel stay neighbourhood neighborhood area sleep',
  understand: 'history overview background culture weather climate language',
  connect: 'wifi internet phone sim',
};

/** A section key as the words of its heading: `get_around` and "Get around" are both "get around". */
const headingWords = (name: string) => name.replaceAll('_', ' ').trim().toLowerCase();

/** The heading a reader sees: "Get around". */
function headingLabel(name: string): string {
  const text = headingWords(name);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The sections that answer the topic, under readable headings. */
export function pickSections(sections: Record<string, string>, topic: string): [string, string][] {
  const wanted = new Set(words(topic));
  const entries = Object.entries(sections).map(([name, text]): [string, string] => [
    headingLabel(name),
    text,
  ]);
  const byHeading = entries.filter(([name]) => {
    const aliases = words(`${name} ${HEADINGS[headingWords(name)] ?? ''}`);
    return aliases.some((alias) => alias.length > 2 && wanted.has(alias));
  });
  if (byHeading.length > 0) return byHeading.slice(0, 3);

  const byText = entries.filter(([, text]) => {
    const said = new Set(words(text));
    return [...wanted].some((word) => word.length > 3 && said.has(word));
  });
  if (byText.length > 0) return byText.slice(0, 2);

  const overview = entries.filter(([name]) => headingWords(name) === 'understand');
  return overview.length > 0 ? overview : entries.slice(0, 1);
}

/** "Rome, Florence and Venice" has one guide per city; take the one on screen or the first. */
function destinationFor(turn: Turn, given: string | undefined): string | undefined {
  const { itinerary, context } = turn.req;
  if (given) return given;
  const day = itinerary?.days.find((d) => d.dayNumber === context?.selectedDayNumber);
  const name = day?.city ?? itinerary?.destination.split(/,|&|\/|\band\b/i)[0];
  return name?.trim() || undefined;
}

export function guideTool(turn: Turn): ChatTool {
  return defineTool({
    name: 'guide',
    description: 'Read the travel guide (Wikivoyage) for the destination about a topic.',
    parameters: Parameters,
    maxCalls: 3,
    fallbackLabel: 'Reading the travel guide',
    label: ({ destination }) => {
      const name = destinationFor(turn, destination);
      return name ? `Reading the ${oneLine(name, 40)} travel guide` : 'Reading the travel guide';
    },
    run: async ({ topic, destination }, { signal, emit }) => {
      const name = destinationFor(turn, destination);
      if (!name) return { error: 'Which destination? Pass it as `destination`.' };

      const guide = await turn.deps.knowledge.travelGuide(name, 'en', signal);
      if (!guide) return { error: `No travel guide was found for ${oneLine(name, 60)}.` };
      const chosen = pickSections(guide.sections, topic);
      if (chosen.length === 0) return { error: 'The travel guide has nothing on this.' };

      if (isSafeHttpUrl(guide.url)) {
        const title = `${oneLine(guide.title, 80)} travel guide (Wikivoyage)`;
        await emit({
          type: 'grounding',
          grounding: { sources: [{ title, url: guide.url, kind: 'wikipedia' }] },
        });
      }
      const body = chosen.map(([heading, text]) => `## ${heading}\n${clip(text, SECTION_CHARS)}`);
      const { block, nonce } = fenceUntrusted(body.join('\n\n'), { label: 'wikivoyage' });
      return {
        sections: chosen.map(([heading]) => heading),
        rule: UNTRUSTED_RULE(nonce),
        text: block,
        note: 'The source is already listed for the traveler.',
      };
    },
    summarize: (result) =>
      Array.isArray(result.sections) ? (result.sections as string[]).join(', ') : undefined,
  });
}
