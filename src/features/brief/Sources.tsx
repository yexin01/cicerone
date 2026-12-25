/** Where the briefing comes from, with the credits its data requires. */

import { ExternalLink } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import type { DestinationBrief } from '../../../shared/schemas.ts';
import { Section } from './Section.tsx';

export function Sources({
  id,
  brief,
  written,
}: {
  id: string;
  brief: DestinationBrief;
  /** The tips and phrases were written by the model. */
  written: boolean;
}) {
  const { attributions, mode } = useCapabilities();
  const demo = mode === 'demo';
  if (brief.sources.length === 0 && attributions.length === 0 && !written) return null;
  return (
    <Section id={id} title="Sources and credits">
      {written ? (
        <p className="text-muted-foreground">
          {demo
            ? 'Demo briefing: sample text written by the app. The links show where a real one reads from.'
            : 'Tips and phrases are AI-written from these sources and general knowledge. Check anything that matters.'}
        </p>
      ) : null}
      {brief.sources.length > 0 ? (
        <ul aria-label="Sources of the briefing" className="flex flex-col gap-1.5">
          {brief.sources.map((source) => (
            <li key={source.url}>
              <ExternalLink href={source.url} showHost>
                {source.title}
              </ExternalLink>
            </li>
          ))}
        </ul>
      ) : null}
      {attributions.length > 0 ? (
        <ul aria-label="Data credits" className="flex flex-col gap-1 text-caption text-muted-foreground">
          {attributions.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
