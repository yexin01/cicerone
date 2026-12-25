import { ArrowRight, Luggage } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { LinkButton } from '../../components/ui/LinkButton.tsx';
import { Page } from '../layout/Page.tsx';

export function HomePage() {
  return (
    <Page className="gap-12 sm:gap-16">
      <header className="flex flex-col items-start gap-5 py-6 sm:py-12">
        <p className="eyebrow text-accent">AI travel planner</p>
        <h1 tabIndex={-1} className="max-w-3xl text-display">
          Trips you can actually walk through.
        </h1>
        <p className="max-w-xl text-lg text-muted-foreground">
          Cicerone drafts your days, then checks every stop against real places, opening hours and travel
          times.
        </p>
        <LinkButton to="/plan" size="lg" trailingIcon={<ArrowRight aria-hidden="true" />}>
          Plan a trip
        </LinkButton>
      </header>
      <EmptyState
        icon={<Luggage />}
        title="No trips yet"
        description="The trips you plan are kept on this device and listed here."
        action={
          <LinkButton to="/trips" variant="outline">
            My trips
          </LinkButton>
        }
      />
    </Page>
  );
}
