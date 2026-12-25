import { Link2Off } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

/** A trip carried entirely in the URL hash: nothing is sent to a server. */
export function LinkSharePage() {
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="Shared with you"
        title="Shared trip"
        description="A plan packed into the link itself."
      />
      <EmptyState
        icon={<Link2Off />}
        title="Nothing to show"
        description="Ask the sender to copy the whole link."
        action={
          <LinkButton to="/" variant="outline">
            Go home
          </LinkButton>
        }
      />
    </Page>
  );
}
