import { Compass, RotateCcw } from 'lucide-react';
import { lazy, memo, Suspense } from 'react';
import { Button, Callout, SandboxedHtml, Spinner } from '../../components/ui/index.ts';
import { GroundedBlock } from './GroundedBlock.tsx';
import { MemoryChips } from './MemoryChips.tsx';
import { PlaceResults } from './PlaceResults.tsx';
import { searchedFor } from './places.ts';
import { ProposalCard } from './ProposalCard.tsx';
import { SourceList } from './SourceList.tsx';
import { hasAnswer, type DroppedKind, type ReplyEntry, type ReplyPart, type ToolPart } from './thread.ts';
import { ToolActivity } from './ToolActivity.tsx';

const Markdown = lazy(() =>
  import('../../components/ui/Markdown.tsx').then((m) => ({ default: m.Markdown })),
);

type Segment =
  | { kind: 'steps'; key: string; steps: ToolPart[] }
  | { kind: 'refused'; key: string; step: ToolPart }
  | { kind: 'part'; key: string; part: Exclude<ReplyPart, ToolPart>; searched: string | undefined };

/** A change the agent tried and was not allowed to make, e.g. to a locked stop. */
const isRefusal = (step: ToolPart) => step.name === 'propose_changes' && step.status === 'error';

/** Consecutive steps become one block; everything else stays where it arrived. */
function segments(parts: ReplyPart[]): Segment[] {
  const found: Segment[] = [];
  let searched: string | undefined;
  parts.forEach((part, index) => {
    const key = `${part.kind}-${index}`;
    if (part.kind !== 'tool') {
      found.push({ kind: 'part', key, part, searched });
      return;
    }
    if (part.name === 'lookup_places') searched = searchedFor(part.label);
    if (isRefusal(part)) {
      found.push({ kind: 'refused', key, step: part });
      return;
    }
    const last = found.at(-1);
    if (last?.kind === 'steps') last.steps.push(part);
    else found.push({ kind: 'steps', key, steps: [part] });
  });
  return found;
}

const DROPPED: Record<DroppedKind, string> = {
  places: 'place cards',
  web: 'web sources',
  change: 'the suggestion card',
};

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

/** What a reply restored after a reload no longer shows. */
function gone(dropped: readonly DroppedKind[]): string {
  if (dropped.every((kind) => kind === 'change')) return 'The suggestion card of this reply is not saved.';
  const names = listed.format(dropped.map((kind) => DROPPED[kind]));
  return `Results are not saved: ${names} from this reply are gone.`;
}

export interface ReplyViewProps {
  tripId: string;
  reply: ReplyEntry;
  /** The day the conversation is about, for adding places. */
  dayInView: number | undefined;
  /** Given on the latest reply, when asking again makes sense. */
  onRetry?: (() => void) | undefined;
  /** Seconds the server asked to wait before the next message. */
  wait: number;
  /** Given on the latest reply: follow-up questions can be asked. */
  onAsk?: ((prompt: string) => void) | undefined;
}

function Retry({ onRetry, wait, label }: { onRetry: () => void; wait: number; label: string }) {
  return (
    <Button size="sm" variant="outline" className="w-fit" disabled={wait > 0} onClick={onRetry}>
      <RotateCcw aria-hidden="true" />
      {wait > 0 ? `${label} in ${wait} s` : label}
    </Button>
  );
}

/** Memoised: while a reply streams in, the ones before it are not parsed again. */
export const ReplyView = memo(function ReplyView(props: ReplyViewProps) {
  const { tripId, reply, dayInView, onRetry, wait, onAsk } = props;
  const { status } = reply;
  const streaming = status === 'streaming';
  const last = reply.parts.at(-1);
  // Something is on its way, and neither a running step nor growing text says so.
  const thinking =
    streaming && last?.kind !== 'text' && !(last?.kind === 'tool' && last.status === 'running');
  const empty = status === 'done' && !hasAnswer(reply);
  const proposes = reply.parts.some((part) => part.kind === 'proposal' && part.proposalId);

  return (
    <li aria-label="Cicerone" className="flex min-w-0 flex-col gap-2.5">
      <p aria-hidden="true" className="eyebrow flex items-center gap-1.5 text-muted-foreground">
        <Compass className="size-3.5 text-primary" />
        Cicerone
      </p>

      {segments(reply.parts).map((segment) => {
        if (segment.kind === 'steps') return <ToolActivity key={segment.key} steps={segment.steps} />;
        if (segment.kind === 'refused') {
          return (
            <Callout key={segment.key} tone="warning" title="A change was refused">
              {segment.step.summary ?? segment.step.label}
            </Callout>
          );
        }
        const { part, key, searched } = segment;
        if (part.kind === 'text') {
          if (!part.text.trim()) return null;
          const plain = (
            <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{part.text}</p>
          );
          return (
            <Suspense key={key} fallback={plain}>
              <Markdown>{part.text}</Markdown>
            </Suspense>
          );
        }
        if (part.kind === 'places') {
          return (
            <PlaceResults
              key={key}
              tripId={tripId}
              places={part.places}
              dayInView={dayInView}
              searched={searched}
            />
          );
        }
        if (part.kind === 'grounded') return <GroundedBlock key={key} answer={part.answer} />;
        if (part.kind === 'memory') return <MemoryChips key={key} items={part.items} />;
        return part.proposalId ? (
          <ProposalCard key={key} tripId={tripId} proposalId={part.proposalId} basis={part.basis} />
        ) : (
          <p key={key} className="text-caption text-muted-foreground">
            A change was suggested, but this trip can no longer be edited here.
          </p>
        );
      })}

      {reply.sources.length > 0 || reply.searchSuggestions.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-border pt-2">
          <SourceList sources={reply.sources} />
          {reply.searchSuggestions.map((html) => (
            <SandboxedHtml key={html} html={html} title="Google Search Suggestions" />
          ))}
        </div>
      ) : null}

      {reply.dropped?.length ? (
        <p className="text-caption text-muted-foreground italic">{gone(reply.dropped)}</p>
      ) : null}

      {thinking ? (
        <p className="flex items-center gap-2 text-caption text-muted-foreground">
          <Spinner size="sm" />
          Thinking
        </p>
      ) : null}

      {status === 'failed' ? (
        <Callout
          tone="danger"
          title="No reply this time"
          action={
            onRetry && reply.error?.retryable !== false ? (
              <Retry onRetry={onRetry} wait={wait} label="Try again" />
            ) : undefined
          }
        >
          {reply.error?.message ?? 'The reply was cut short.'}
        </Callout>
      ) : null}
      {status === 'stopped' || empty ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-caption text-muted-foreground">{empty ? 'No answer came back.' : 'Stopped.'}</p>
          {onRetry ? <Retry onRetry={onRetry} wait={wait} label="Ask again" /> : null}
        </div>
      ) : null}

      {/* Not beside a suggested change: appearing when the reply ends, they would push its buttons
          from under the finger. Deciding is what comes next. */}
      {onAsk && !streaming && reply.prompts.length > 0 && !proposes ? (
        <ul aria-label="Suggested questions" className="flex flex-wrap gap-2">
          {reply.prompts.map((prompt) => (
            <li key={prompt}>
              <Button size="sm" variant="outline" className="rounded-full" onClick={() => onAsk(prompt)}>
                {prompt}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
});
