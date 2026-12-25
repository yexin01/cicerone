import type { SourceRef } from '../../../shared/schemas.ts';
import { ExternalLink } from '../../components/ui/index.ts';

/** Numbered sources. Only http(s) addresses become links. */
export function SourceList({ sources }: { sources: SourceRef[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-caption">
      <p className="font-semibold text-muted-foreground" aria-hidden="true">
        Sources
      </p>
      <ol aria-label="Sources" className="flex list-decimal flex-col gap-1 pl-5 marker:text-muted-foreground">
        {sources.map((source, index) => (
          // one page can be cited twice
          <li key={`${index} ${source.url}`} className="break-words">
            {/* Redirect links of grounded answers name their real site in `domain`. */}
            <ExternalLink href={source.url} showHost={!source.domain}>
              {source.title || source.domain || source.url}
            </ExternalLink>
            {source.domain && source.domain !== source.title ? (
              <span className="text-muted-foreground"> ({source.domain})</span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
