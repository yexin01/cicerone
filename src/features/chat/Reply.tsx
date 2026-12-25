import { CircleCheck, CircleX, Globe } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { Button, ExternalLink, SandboxedHtml, Spinner } from '../../components/ui/index.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { PlaceCard } from '../places/index.ts';
import type { GroundedAnswer } from '../../../shared/api.ts';
import type { SourceRef } from '../../../shared/schemas.ts';
import type { ChatReply } from './chatStore.ts';
import { ProposalCard } from './ProposalCard.tsx';

// The Markdown renderer is only needed once there is a reply to show.
const Markdown = lazy(() =>
  import('../../components/ui/Markdown.tsx').then((module) => ({ default: module.Markdown })),
);

function Sources({ sources }: { sources: SourceRef[] }) {
  if (sources.length === 0) return null;
  return (
    <ol aria-label="Sources" className="flex list-decimal flex-col gap-0.5 pl-5 text-caption">
      {sources.map((source) => (
        <li key={source.url}>
          <ExternalLink href={source.url} showHost>
            {source.title}
          </ExternalLink>
        </li>
      ))}
    </ol>
  );
}

/** A live web answer: shown exactly as returned, with its sources and Search Suggestions. */
function Grounded({ answer }: { answer: GroundedAnswer }) {
  const html = answer.grounding.searchEntryPointHtml;
  return (
    <section aria-label="Live web answer" className="flex flex-col gap-2 rounded-lg border border-info p-3">
      <p className="eyebrow flex items-center gap-1.5">
        <Globe aria-hidden="true" className="size-3.5" />
        Live from the web
      </p>
      <p className="text-sm whitespace-pre-wrap">{answer.text}</p>
      <Sources sources={answer.grounding.sources} />
      {html ? <SandboxedHtml html={html} title="Google Search Suggestions" /> : null}
      <p className="text-xs text-muted-foreground">
        Retrieved <time dateTime={answer.generatedAt}>{new Date(answer.generatedAt).toLocaleString()}</time>
      </p>
    </section>
  );
}

export function Reply({
  tripId,
  reply,
  latest,
  onPrompt,
  onRetry,
}: {
  tripId: string;
  reply: ChatReply;
  latest: boolean;
  onPrompt: (text: string) => void;
  onRetry: () => void;
}) {
  return (
    <li className="flex flex-col gap-2" aria-label="Cicerone">
      {reply.tools.length > 0 ? (
        <ul aria-label="What Cicerone did" className="flex flex-col gap-1 text-caption text-muted-foreground">
          {reply.tools.map((tool) => (
            <li key={tool.id} className="flex items-center gap-1.5">
              {tool.status === 'start' && reply.status === 'streaming' ? (
                <Spinner size="sm" />
              ) : tool.status === 'error' ? (
                <CircleX aria-hidden="true" className="size-3.5 text-danger" />
              ) : (
                <CircleCheck aria-hidden="true" className="size-3.5 text-success" />
              )}
              <span>
                {tool.label}
                {tool.status === 'error' ? <span> (failed)</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {reply.text ? (
        <Suspense fallback={<p className="text-sm whitespace-pre-wrap">{reply.text}</p>}>
          <Markdown className="text-sm">{reply.text}</Markdown>
        </Suspense>
      ) : reply.status === 'streaming' ? (
        <p className="text-sm text-muted-foreground">Thinking</p>
      ) : null}
      {reply.grounded.map((answer) => (
        <Grounded key={answer.generatedAt + answer.text} answer={answer} />
      ))}
      <Sources sources={reply.sources} />
      {reply.places.length > 0 ? (
        <ul aria-label="Places" className="flex flex-col gap-2">
          {reply.places.map((place) => (
            <li key={`${place.provider}:${place.id}`}>
              <PlaceCard
                place={place}
                compact
                actions={
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Details for ${place.name}`}
                    onClick={() =>
                      useUiStore
                        .getState()
                        .openDetails({ place: { provider: place.provider, id: place.id }, name: place.name })
                    }
                  >
                    Details
                  </Button>
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {reply.proposals.map((proposal) => (
        <ProposalCard key={proposal.id} tripId={tripId} id={proposal.id} lines={proposal.lines} />
      ))}
      {reply.status === 'stopped' ? <p className="text-caption text-muted-foreground">Stopped.</p> : null}
      {reply.status === 'failed' ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-lg bg-danger-subtle p-3 text-sm">
          <p>{reply.error}</p>
          {latest ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
      {latest && reply.status === 'done' && reply.prompts.length > 0 ? (
        <ul aria-label="Suggested questions" className="flex flex-wrap gap-2">
          {reply.prompts.map((prompt) => (
            <li key={prompt}>
              <Button size="sm" variant="outline" onClick={() => onPrompt(prompt)}>
                {prompt}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
