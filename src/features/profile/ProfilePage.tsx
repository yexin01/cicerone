/**
 * Everything Cicerone believes about the traveler: visible, editable, exportable and deletable.
 * Changes save themselves.
 */

import { Check, CircleAlert, LoaderCircle } from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';
import { useLocationProperty } from 'wouter/use-browser-location';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import { Callout } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import {
  hasProfileContent,
  LazySetupDialog,
  MemorySuggestions,
  patchState,
  useOnboardingState,
} from '../onboarding/index.ts';
import { useUnsaved } from './autosave.ts';
import { BasicsSection } from './BasicsSection.tsx';
import { CompanionsSection } from './CompanionsSection.tsx';
import { MemoriesSection } from './MemoriesSection.tsx';
import { NeedsSection } from './NeedsSection.tsx';
import { PrivacySection } from './PrivacySection.tsx';
import { SourcesSection } from './SourcesSection.tsx';
import { StyleSection } from './StyleSection.tsx';
import { SummaryCard } from './SummaryCard.tsx';
import { TasteSection } from './TasteSection.tsx';

const SECTIONS = [
  { id: 'basics', label: 'Basics' },
  { id: 'style', label: 'Travel style' },
  { id: 'needs', label: 'Needs' },
  { id: 'companions', label: 'Companions' },
  { id: 'memories', label: 'Memories' },
  { id: 'taste', label: 'Taste' },
  { id: 'privacy', label: 'Privacy and data' },
  { id: 'data-sources', label: 'Data sources' },
];

function goTo(id: string, smooth: boolean): void {
  const section = document.getElementById(id);
  if (!section) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  section.scrollIntoView({ block: 'start', behavior: smooth && !still ? 'smooth' : 'auto' });
  section.focus({ preventScroll: true });
}

/** `/profile#data-sources` arrives at that section. */
function useLinkedSection(): void {
  const hash = useLocationProperty(() => window.location.hash);
  useEffect(() => {
    const id = hash.slice(1);
    if (!SECTIONS.some((section) => section.id === id)) return;
    // after the shell has scrolled to the top and focused the page heading
    const frame = requestAnimationFrame(() => goTo(id, false));
    return () => cancelAnimationFrame(frame);
  }, [hash]);
}

export function ProfilePage() {
  useLinkedSection();
  const [quiz, setQuiz] = useState(false);
  const reviewNote = useOnboardingState((s) => s.reviewNote);
  const known = useProfileStore((s) => hasProfileContent(s.profile));

  const jump = (id: string) => (event: MouseEvent) => {
    event.preventDefault();
    goTo(id, true);
  };

  return (
    <Page className="gap-6 sm:gap-8">
      <div className="flex flex-col gap-2">
        <PageHeader
          title="Your travel profile"
          description="Everything Cicerone knows about you. All of it is optional: change or delete any part."
        />
        <SaveStatus />
      </div>

      {reviewNote === 'due' || reviewNote === 'shown' ? (
        <Callout
          title={known ? 'Look over your profile' : 'New: your travel profile'}
          onDismiss={() => patchState({ reviewNote: 'done' })}
        >
          You used Cicerone before this page existed.{' '}
          {known
            ? 'Check that what it knows is right, and add only what you like.'
            : 'Add only what you like: the next plan takes it into account.'}
        </Callout>
      ) : null}

      <div className="grid min-w-0 gap-8 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start lg:gap-10">
        <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-[calc(var(--header-height)+1rem)] lg:order-2 lg:max-h-[calc(100dvh-var(--header-height)-2rem)] lg:overflow-y-auto">
          <SummaryCard onTakeQuiz={() => setQuiz(true)} />
          <nav aria-label="On this page" className="-mx-4 min-w-0 sm:mx-0">
            <ul className="flex gap-2 overflow-x-auto px-4 py-1 sm:flex-wrap sm:px-0 lg:flex-col lg:gap-0">
              {SECTIONS.map((section) => (
                <li key={section.id} className="shrink-0">
                  <a
                    href={`#${section.id}`}
                    onClick={jump(section.id)}
                    className="flex min-h-9 items-center rounded-full border border-border bg-surface px-3 text-caption font-semibold whitespace-nowrap no-underline hover:bg-muted pointer-coarse:min-h-11 lg:rounded-md lg:border-0 lg:bg-transparent lg:text-muted-foreground lg:hover:text-foreground"
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <div className="flex min-w-0 flex-col gap-10 lg:order-1">
          <MemorySuggestions />
          <BasicsSection />
          <StyleSection />
          <NeedsSection />
          <CompanionsSection />
          <MemoriesSection />
          <TasteSection />
          <PrivacySection />
          <SourcesSection />
        </div>
      </div>

      {quiz ? <LazySetupDialog mode="revisit" onClose={() => setQuiz(false)} /> : null}
    </Page>
  );
}

function SaveStatus() {
  const unsaved = useUnsaved((s) => s.fields);
  const error = useProfileStore((s) => s.persistError);
  return (
    <p className="flex items-center gap-1.5 text-caption text-muted-foreground [&_svg]:size-3.5">
      {error ? (
        <>
          <CircleAlert aria-hidden="true" className="text-warning" />
          Not saved on this device
        </>
      ) : unsaved > 0 ? (
        <>
          <LoaderCircle aria-hidden="true" className="animate-spin" />
          Saving…
        </>
      ) : (
        <>
          <Check aria-hidden="true" className="text-success" />
          All changes saved on this device
        </>
      )}
    </p>
  );
}
