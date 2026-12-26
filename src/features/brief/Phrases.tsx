/** A few words to say: copy them to show someone, or hear them first. */

import { Copy, Volume2 } from 'lucide-react';
import { IconButton, toast } from '../../components/ui/index.ts';
import type { DestinationBrief } from '../../../shared/schemas.ts';
import { Lines, Section } from './Section.tsx';
import { useSpeaker } from './speech.ts';

type Phrase = NonNullable<DestinationBrief['phrases']>[number];

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied.');
  } catch {
    toast.error('Could not copy. Select the text and copy it instead.');
  }
}

export function Phrases({
  id,
  brief,
  pending,
}: {
  id: string;
  brief: DestinationBrief | undefined;
  pending: boolean;
}) {
  const speak = useSpeaker(brief?.phrasesLanguage, brief?.countryCode);
  // Missing outside secure pages and in some in-app browsers.
  const canCopy = 'clipboard' in navigator;
  const phrases: Phrase[] = brief?.phrases ?? [];
  return (
    <Section id={id} title="Useful phrases">
      {pending ? <Lines count={4} label="Collecting phrases" /> : null}
      <ul className="flex flex-col divide-y divide-border">
        {phrases.map((p, i) => (
          <li key={`${i} ${p.phrase}`} className="flex items-center gap-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold break-words">
                {/* bdi: a question mark belongs at the left end of Arabic and Hebrew */}
                <bdi lang={brief?.phrasesLanguage}>{p.phrase}</bdi>
              </p>
              <p className="text-muted-foreground">
                {p.translation}
                {p.pronunciation ? <span className="italic"> · say “{p.pronunciation}”</span> : null}
              </p>
            </div>
            {speak ? (
              <IconButton label={`Say “${p.phrase}” aloud`} onClick={() => speak(p.phrase)}>
                <Volume2 aria-hidden="true" />
              </IconButton>
            ) : null}
            {canCopy ? (
              <IconButton label={`Copy “${p.phrase}”`} onClick={() => void copy(p.phrase)}>
                <Copy aria-hidden="true" />
              </IconButton>
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}
