import { CircleUserRound } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function ProfilePage() {
  return (
    <Page width="narrow">
      <PageHeader title="Profile" description="How you like to travel. You can see and change everything." />
      <EmptyState
        icon={<CircleUserRound />}
        title="Nothing saved yet"
        description="Your pace, tastes and needs will appear here."
      />
    </Page>
  );
}
