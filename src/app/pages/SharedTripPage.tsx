import { Link2Off } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function SharedTripPage() {
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="Shared with you"
        title="Shared trip"
        description="A read-only copy of someone's plan."
      />
      <EmptyState
        icon={<Link2Off />}
        title="Nothing to show"
        description="This link has no trip behind it yet."
        action={
          <LinkButton to="/" variant="outline">
            Go home
          </LinkButton>
        }
      />
    </Page>
  );
}
