import { Signpost } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function NotFoundPage() {
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="Error 404"
        title="Page not found"
        description="That address does not lead anywhere."
      />
      <EmptyState
        icon={<Signpost />}
        title="Wrong turn"
        description="The link may be old or mistyped."
        action={<LinkButton to="/">Go home</LinkButton>}
      />
    </Page>
  );
}
