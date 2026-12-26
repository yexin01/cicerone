/** `guide`: the relevant Wikivoyage sections for the destination, as untrusted reference text. */
import { z } from 'zod';
import { isSafeHttpUrl } from '../../../../shared/links.ts';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from '../../../lib/prompt.ts';
import { firstPlace } from '../../brief/common.ts';
import { namesSeveral } from '../../planner/areas.ts';
import { today } from '../prompt.ts';
import { oneLine, words } from '../text.ts';
import { dayInView } from '../trip.ts';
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

const same = (a = '', b = '') => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The names to look the guide up by, best first. On a trip through several towns, the one in view.
 * Otherwise what the trip is called, uncut: its ending tells Paris in Texas from the other one, and
 * "Trinidad and Tobago" is one place. Only a list of places may fall back on the first of them.
 */
function guideNames({ req, deps }: Turn, given: string | undefined): string[] {
  if (given) return [given];
  if (!req.itinerary) return [];
  const { destination, days } = req.itinerary;
  const town = dayInView(req.itinerary, { ...req.context, today: today(deps, req) })?.city;
  const [first, ...rest] = destination.split(',');
  if (town && !same(town, first)) return [town];
  const isList = namesSeveral(destination) || rest.some((part) => days.some(({ city }) => same(city, part)));
  return [destination, ...(isList ? [town ?? firstPlace(destination)] : [])].filter((name) => name.trim());
}

export function guideTool(turn: Turn): ChatTool {
  return defineTool({
    name: 'guide',
    description: 'Read the travel guide (Wikivoyage) for the destination about a topic.',
    parameters: Parameters,
    maxCalls: 3,
    lookup: true,
    fallbackLabel: 'Reading the travel guide',
    label: ({ destination }) => {
      const name = guideNames(turn, destination)[0]?.split(',')[0];
      return name ? `Reading the ${oneLine(name, 40)} travel guide` : 'Reading the travel guide';
    },
    run: async ({ topic, destination }, { signal, emit }) => {
      const names = guideNames(turn, destination);
      if (!names[0]) return { error: 'Which destination? Pass it as `destination`.' };

      let guide: Awaited<ReturnType<typeof turn.deps.knowledge.travelGuide>> = null;
      for (const name of names) guide ??= await turn.deps.knowledge.travelGuide(name, 'en', signal);
      if (!guide) return { error: `No travel guide was found for ${oneLine(names[0], 60)}.` };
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
