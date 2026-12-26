/**
 * "Live updates": view-time only. The answer is shown exactly as the search returned it, with its
 * sources and Google's Search Suggestions, and it is never written to the device.
 */

import { RefreshCw } from 'lucide-react';
import { GroundedText } from '../../components/ui/GroundedText.tsx';
import { Button, ExternalLink, SandboxedHtml } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import type { GroundedAnswer } from '../../../shared/api.ts';
import { Lines, Section } from './Section.tsx';

function retrieved(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function Answer({ answer, demo }: { answer: GroundedAnswer; demo: boolean }) {
  const { text, grounding, generatedAt } = answer;
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-info/35 bg-info-subtle p-3">
      <p className="text-caption text-muted-foreground">
        {demo ? (
          'Demo answer: nothing was searched.'
        ) : (
          <>
            From a web search, retrieved <time dateTime={generatedAt}>{retrieved(generatedAt)}</time>
          </>
        )}
      </p>
      <GroundedText text={text} />
      {grounding.sources.length > 0 ? (
        <ol
          aria-label="Sources of the live updates"
          className="flex list-decimal flex-col gap-1.5 pl-5 text-caption"
        >
          {grounding.sources.map((source, i) => (
            <li key={`${i} ${source.url}`}>
              <ExternalLink href={source.url} showHost>
                {source.title}
              </ExternalLink>
            </li>
          ))}
        </ol>
      ) : null}
      {grounding.searchEntryPointHtml ? (
        <SandboxedHtml html={grounding.searchEntryPointHtml} title="Google Search Suggestions" />
      ) : null}
    </div>
  );
}

export function LiveUpdates({
  id,
  answer,
  state,
  online,
  refreshing,
  failed,
  onRefresh,
}: {
  id: string;
  answer: GroundedAnswer | undefined;
  /** `checked`: asked since the page was loaded; `saved`: only the kept copy is here. */
  state: 'checking' | 'checked' | 'saved';
  online: boolean;
  refreshing: boolean;
  /** The last refresh did not get through. */
  failed: boolean;
  onRefresh: () => void;
}) {
  const capabilities = useCapabilities();
  const searching = capabilities.status !== 'ready' || capabilities.webSearch;
  const demo = capabilities.mode === 'demo';
  const refresh =
    state !== 'checking' && searching ? (
      <Button
        variant="ghost"
        size="sm"
        leadingIcon={<RefreshCw aria-hidden="true" />}
        loading={refreshing}
        aria-disabled={!online || undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          if (online) onRefresh();
        }}
      >
        {state === 'checked' ? 'Refresh' : 'Check now'}
      </Button>
    ) : null;

  return (
    <Section id={id} title="Live updates" aside={refresh}>
      {state === 'checking' ? <Lines label={demo ? 'Preparing a demo answer' : 'Checking the web'} /> : null}
      {state === 'saved' && searching ? (
        <p className="text-muted-foreground">
          Live updates are not kept on this device.{' '}
          {online ? 'Check now for news about your dates.' : 'You can check again when you are online.'}
        </p>
      ) : null}
      {state !== 'checking' && !answer && !(state === 'saved' && searching) ? (
        <p className="text-muted-foreground">
          {searching
            ? 'No live check could be made this time.'
            : 'Web search is not set up on this server, so there are no live updates.'}
        </p>
      ) : null}
      {failed ? (
        <p role="status" className="text-caption text-warning">
          Could not refresh.{answer ? ' Below is the earlier check.' : ''}
        </p>
      ) : null}
      {answer ? <Answer answer={answer} demo={demo} /> : null}
    </Section>
  );
}
