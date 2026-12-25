/**
 * "Data sources": the credits the providers in use require, and the map tiles'. Always shown in
 * full, one per line.
 */

import { Fragment, type ReactNode } from 'react';
import { ExternalLink, Skeleton } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { ProfileSection } from './ProfileSection.tsx';

/** Credits whose licence asks for a link. */
const LINKS: ReadonlyArray<[phrase: string, href: string]> = [
  ['OpenStreetMap', 'https://www.openstreetmap.org/copyright'],
  ['Open-Meteo.com', 'https://open-meteo.com/'],
];

function linked(credit: string): ReactNode {
  const found = LINKS.find(([phrase]) => credit.includes(phrase));
  if (!found) return credit;
  const [phrase, href] = found;
  const [before, ...after] = credit.split(phrase);
  return (
    <>
      {before}
      <ExternalLink href={href} showHost={false} plain>
        {phrase}
      </ExternalLink>
      {after.join(phrase)}
    </>
  );
}

/**
 * A tile server's credit may be written as HTML. It is read as text and safe links, never inserted
 * as markup.
 */
function fromHtml(credit: string): ReactNode {
  if (!credit.includes('<')) return linked(credit);
  const walk = (node: Node, key: number): ReactNode => {
    if (node instanceof HTMLAnchorElement) {
      return (
        <ExternalLink key={key} href={node.getAttribute('href')} showHost={false} plain>
          {node.textContent}
        </ExternalLink>
      );
    }
    if (node.nodeType === Node.TEXT_NODE) return <Fragment key={key}>{node.textContent}</Fragment>;
    return <Fragment key={key}>{Array.from(node.childNodes, walk)}</Fragment>;
  };
  const { body } = new DOMParser().parseFromString(credit, 'text/html');
  return Array.from(body.childNodes, walk);
}

export function SourcesSection() {
  const { status, mode, mapKind, attributions, tiles } = useCapabilities();
  // Google draws its own map credit; tiles of our own need theirs listed
  const credits = [...new Set([...attributions, ...(mapKind === 'leaflet' ? [tiles.attribution] : [])])];

  return (
    <ProfileSection
      id="data-sources"
      title="Data sources"
      description="Places, maps, routes, weather and reference facts come from these services. Plans are written by an AI model: check what matters before you rely on it."
    >
      {mode === 'demo' ? (
        <p className="text-sm text-muted-foreground">
          This is a demo: places, weather and prices are made up. Only the map is real.
        </p>
      ) : null}
      {status === 'loading' ? (
        <Skeleton className="h-16" />
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {credits.map((credit) => (
            <li key={credit} className="break-words">
              {fromHtml(credit)}
            </li>
          ))}
        </ul>
      )}
      {status === 'offline' ? (
        <p className="text-caption text-muted-foreground">
          The full list appears when Cicerone can be reached again.
        </p>
      ) : null}
    </ProfileSection>
  );
}
