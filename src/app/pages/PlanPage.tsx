import { Route } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Page, PageHeader } from '../layout/Page.tsx';

export function PlanPage() {
  return (
    <Page width="narrow">
      <PageHeader
        eyebrow="New trip"
        title="Where to?"
        description="Tell Cicerone about the trip you have in mind."
      />
      <EmptyState icon={<Route />} title="The trip form is not here yet" description="It is being built." />
    </Page>
  );
}
