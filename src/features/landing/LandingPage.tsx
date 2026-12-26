import { BookmarkPlus, Clock, Inbox, MapPinCheck, Pencil, Save, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Page } from '../../app/layout/Page.tsx';
import { Card, LinkButton } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { ContinuePlanning } from './ContinuePlanning.tsx';
import { DescribeCard } from './DescribeCard.tsx';
import { Ideas } from './Ideas.tsx';
import { InspireCard } from './InspireCard.tsx';
import { ModeNotice, RunNotice } from './Notices.tsx';

const PROMISES: Array<{ icon: ReactNode; title: string; text: string }> = [
  {
    icon: <MapPinCheck />,
    title: 'Real places',
    text: 'Each stop is matched against map data. One that cannot be confirmed says so.',
  },
  {
    icon: <Clock />,
    title: 'Hours and travel times',
    text: 'Days are fitted around opening hours and the way between stops. Estimates are labeled.',
  },
  { icon: <Pencil />, title: 'Yours to change', text: 'Move, swap, lock or remove any stop, and undo.' },
];
const kept = (accounts: boolean) => ({
  icon: <Save />,
  title: 'Yours to keep',
  text: accounts
    ? 'Trips are saved in this browser, and in your account when you are signed in.'
    : 'Trips are saved in this browser, and you can download a backup of them.',
});

function SavedCard() {
  return (
    <Card as="section" aria-labelledby="saved-title" className="flex flex-col gap-3 p-5">
      <h2 id="saved-title" className="flex items-center gap-2 text-subheading">
        <BookmarkPlus aria-hidden="true" className="size-4 text-primary" />
        Start from something saved
      </h2>
      <p className="text-sm text-muted-foreground">
        A video, an article, a map list, a screenshot or your own notes: Cicerone picks out the places so you
        can keep the ones you want.
      </p>
      <LinkButton
        to="/import"
        variant="outline"
        className="mt-auto self-start"
        leadingIcon={<Inbox aria-hidden="true" className="size-4" />}
      >
        Import places
      </LinkButton>
    </Card>
  );
}

export function LandingPage() {
  const { cloud } = useCapabilities();
  const ideas = useRef<HTMLHeadingElement>(null);
  // Bring the ideas into view and to the keyboard, once they have a place on the page.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!asked) return;
    ideas.current?.focus({ preventScroll: true });
    ideas.current?.scrollIntoView({ block: 'start' });
  }, [asked]);

  return (
    <Page className="gap-6 sm:gap-6 sm:py-8">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="eyebrow text-accent">Cicerone</p>
          <h1 tabIndex={-1} className="max-w-2xl text-balance">
            Plan a trip you can actually take
          </h1>
          <p className="max-w-2xl text-muted-foreground">
            Cicerone drafts your days, checks stops against real places and opening hours, times the travel
            between them, and leaves every one yours to change.
          </p>
        </div>
        <LinkButton
          to="/plan"
          size="lg"
          className="shrink-0 self-start lg:self-auto"
          leadingIcon={<Sparkles aria-hidden="true" className="size-4" />}
        >
          Plan a trip
        </LinkButton>
      </header>
      <div className="flex flex-col gap-3 empty:hidden">
        <RunNotice />
        <ModeNotice />
      </div>
      <ContinuePlanning />
      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        <DescribeCard />
        <InspireCard onAsked={() => setAsked((n) => n + 1)} />
        <SavedCard />
      </div>
      <Ideas headingRef={ideas} />
      <section aria-labelledby="trust-title" className="flex flex-col gap-4 border-t border-border pt-6">
        <h2 id="trust-title">Why you can trust the plan</h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[...PROMISES, kept(cloud)].map(({ icon, title, text }) => (
            <li key={title} className="flex flex-col gap-1.5">
              <span aria-hidden="true" className="text-primary [&_svg]:size-5">
                {icon}
              </span>
              <h3 className="text-sm font-semibold">{title}</h3>
              <p className="text-sm text-muted-foreground">{text}</p>
            </li>
          ))}
        </ul>
      </section>
    </Page>
  );
}
