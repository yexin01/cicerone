import { CloudOff, Link2Off } from 'lucide-react';
import { Page, PageHeader } from '../../../app/layout/Page.tsx';
import { EmptyState, ErrorState, LinkButton } from '../../../components/ui/index.ts';
import type { LinkProblem } from '../model/sharedTrip.ts';

export type Problem = LinkProblem | 'no_accounts' | 'unreachable';

const EXPLAIN: Record<Exclude<Problem, 'unreachable'>, { title: string; description: string }> = {
  damaged: {
    title: 'The link is incomplete or damaged',
    description: 'Ask the sender to copy the whole link again, or to send the trip as a file.',
  },
  too_large: {
    title: 'The trip in this link is too large to open',
    description: 'Ask the sender for the trip file instead.',
  },
  not_found: {
    title: 'This link has been switched off, or never existed',
    description: 'Ask the sender for a new one.',
  },
  no_accounts: {
    title: 'Short links cannot be opened here',
    description:
      'This copy of Cicerone has no accounts to look them up in. Ask the sender for a link that carries the trip.',
  },
};

export function LinkProblemScreen({ problem, onRetry }: { problem: Problem; onRetry?: () => void }) {
  const unreachable = problem === 'unreachable';
  const ownTrip = (
    <LinkButton to="/plan" variant={unreachable ? 'outline' : 'primary'}>
      Plan a trip of your own
    </LinkButton>
  );
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="Shared with you"
        title={unreachable ? 'The shared trip could not be loaded' : 'This link does not open a trip'}
      />
      {unreachable ? (
        <ErrorState
          title="No answer from the server"
          message="Check your connection, then try again. The link may well be fine."
          {...(onRetry ? { onRetry } : {})}
          action={ownTrip}
        />
      ) : (
        <EmptyState
          icon={problem === 'no_accounts' ? <CloudOff /> : <Link2Off />}
          title={EXPLAIN[problem].title}
          description={EXPLAIN[problem].description}
          action={ownTrip}
        />
      )}
    </Page>
  );
}
