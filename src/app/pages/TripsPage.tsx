import { Luggage, Plus } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function TripsPage() {
  return (
    <Page>
      <PageHeader title="My trips" description="Everything you have planned, newest first." />
      <EmptyState
        icon={<Luggage />}
        title="No trips yet"
        description="Plan your first trip and it will wait for you here."
        action={
          <LinkButton to="/plan" leadingIcon={<Plus aria-hidden="true" />}>
            Plan a trip
          </LinkButton>
        }
      />
    </Page>
  );
}
