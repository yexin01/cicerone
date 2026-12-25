import { Sun } from 'lucide-react';
import { useParams } from 'wouter';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function TodayPage() {
  const { id = '' } = useParams();
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="On the trip"
        title="Today"
        description="What is now, what is next and when to leave."
      />
      <EmptyState
        icon={<Sun />}
        title="Nothing scheduled today"
        action={
          <LinkButton to={`/trip/${encodeURIComponent(id)}`} variant="outline">
            Open the whole trip
          </LinkButton>
        }
      />
    </Page>
  );
}
