import { MapPinOff } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { useDocumentTitle } from '../../components/ui/hooks/useDocumentTitle.ts';
import { Page, PageHeader } from '../layout/Page.tsx';

export function TripNotFound() {
  useDocumentTitle('Trip not found');
  return (
    <Page width="narrow">
      <PageHeader title="We could not find that trip" />
      <EmptyState
        icon={<MapPinOff />}
        title="It is not saved in this browser"
        description="It may have been deleted, or it was planned on another device. A share link opens it here."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <LinkButton to="/trips">My trips</LinkButton>
            <LinkButton to="/plan" variant="outline">
              Plan a new trip
            </LinkButton>
          </div>
        }
      />
    </Page>
  );
}
