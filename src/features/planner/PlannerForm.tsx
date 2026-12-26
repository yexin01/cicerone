import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Button, Callout, Card, Collapsible, toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import type { ImportBookingResponse } from '../../../shared/api.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import { AuthDialog, useSession } from '../auth/index.ts';
import { takeForSetup } from '../import/handoff.ts';
import { bookingFill } from './form/booking.ts';
import { DailyNeeds } from './form/DailyNeeds.tsx';
import { Enjoy } from './form/Enjoy.tsx';
import type { FormApi } from './form/formApi.ts';
import { IntakeNote } from './form/IntakeNote.tsx';
import { MustSees, Notes, Stay } from './form/StayAndPlaces.tsx';
import { Travel } from './form/Travel.tsx';
import { WhereWhen } from './form/WhereWhen.tsx';
import { WhoBudget } from './form/WhoBudget.tsx';
import {
  chooseCompanions,
  DraftSchema,
  effective,
  overLimit,
  validate,
  withOverride,
  type FieldName,
  type IntakeField,
  type Overrides,
  type PlannerDraft,
} from './model.ts';
import { useUnfinishedPlan } from './otherTab.ts';
import { startPlanning } from './planning.ts';
import { chosenWishlist, sortForDestination, useSavedPlaces } from './savedPlaces.ts';
import { needsSummary, placesSummary, requestSentence, staySummary, travelSummary } from './summary.ts';
import { useDraft } from './useDraft.ts';

// Loaded when first asked for. The file, not the feature's index: importing the whole index on
// demand makes a chunk cycle and loads the inbox screens along with the dialog.
const BookingImportDialog = lazy(() =>
  import('../import/BookingImportDialog.tsx').then((module) => ({ default: module.BookingImportDialog })),
);

type SectionId = 'needs' | 'travel' | 'stay' | 'places' | 'notes';

/** Sections that already hold something start open. */
function filledSections(draft: PlannerDraft): Set<SectionId> {
  const { overrides } = draft;
  const open = new Set<SectionId>();
  const needs = ['dietary', 'mobility', 'avoid', 'transportModes', 'dayStart', 'dayEnd'] as const;
  if (needs.some((field) => overrides[field] !== undefined)) open.add('needs');
  if (travelSummary(draft)) open.add('travel');
  if (draft.stay.name.trim() || draft.stay.address.trim()) open.add('stay');
  if (draft.mustSee.trim() || draft.savedPlaces.length > 0) open.add('places');
  if (draft.notes.trim()) open.add('notes');
  return open;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Card as="section" aria-labelledby={id} className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 id={id} className="text-heading">
        {title}
      </h2>
      {children}
    </Card>
  );
}

function SectionTitle({ title, summary }: { title: string; summary: string }) {
  return (
    <span className="flex min-w-0 flex-col py-1">
      <span>{title}</span>
      <span className="truncate text-caption font-normal text-muted-foreground">{summary || 'Optional'}</span>
    </span>
  );
}

export function PlannerForm({ notice }: { notice?: ReactNode }) {
  const profile = useProfileStore((s) => s.profile);
  const today = todayInTimeZone();
  const { draft, latest, change, replace } = useDraft();
  const saved = useSavedPlaces();
  const value = effective(draft, profile, today);

  const [attempted, setAttempted] = useState(false);
  const errors = attempted ? validate(draft, value, today) : overLimit(draft);
  const [open, setOpen] = useState(() => filledSections(draft));
  const [importing, setImporting] = useState(false);
  // a booking for another day than the one chosen: said for as long as that day stays chosen
  const [otherDay, setOtherDay] = useState<{ note: string; chosen: string } | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const { unfinished, forget } = useUnfinishedPlan(draft.submitted !== undefined && !notice);

  const { status, canPlan, authRequired } = useCapabilities();
  const signedOut = useSession().status === 'signed-out';
  const online = useOnlineStatus();
  const unavailable = status === 'ready' && !canPlan;

  const element = useRef<HTMLFormElement>(null);
  const summaryId = useId();
  const moreId = useId();

  // Focus the first field that needs attention once its message is on screen.
  const [rejected, setRejected] = useState(0);
  useEffect(() => {
    if (rejected) element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [rejected]);

  const form: FormApi = {
    draft,
    value,
    profile,
    today,
    errors,
    change,
    override: (field, next) =>
      change(
        field === 'companions'
          ? chooseCompanions(latest.current, profile, next as Overrides['companions'])
          : { overrides: withOverride(latest.current, profile, field, next) },
      ),
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // "9:--" is on screen but is not a time, and would be left out of the plan without a word: the
    // browser itself says what is missing
    const unfinished = [...(element.current?.querySelectorAll('input') ?? [])].find(
      (input) => input.validity.badInput,
    );
    if (unfinished) {
      unfinished.reportValidity();
      return;
    }
    const current = latest.current;
    const found = validate(current, effective(current, profile, today), today);
    setAttempted(true);
    if (Object.keys(found).length > 0) {
      setRejected((n) => n + 1);
      return;
    }
    // those in the destination go first: a plan has room for only so many
    const places = sortForDestination(saved, current.destination.name);
    startPlanning(current, today, chosenWishlist(places, current.savedPlaces));
  };

  // fills the form only: there is no trip yet, and no other trip is touched
  const takeBooking = (booking: ImportBookingResponse) => {
    const current = latest.current;
    const { patch, filled, keptDates } = bookingFill(current, booking);
    setOtherDay(keptDates ? { note: keptDates, chosen: current.startDate } : null);
    if (filled.length === 0) {
      toast.info('Nothing new to add from that booking');
      return;
    }
    change(patch);
    toast.success('Added to your trip details', { description: filled.join(', ') });
  };

  // a booking read on /import while there was no trip to add it to
  const takeWaiting = useEffectEvent(() => {
    const booking = takeForSetup();
    if (!booking) return;
    takeBooking(booking);
    // show what it filled in
    setOpen((before) => new Set([...before, ...filledSections(latest.current)]));
  });
  // on the next tick: the form is complete, and a mount that is thrown away takes nothing
  useEffect(() => {
    const timer = setTimeout(() => takeWaiting(), 0);
    return () => clearTimeout(timer);
  }, []);

  const answer = (field: IntakeField) => {
    const target = element.current?.querySelector<HTMLElement>(`[data-field="${field}"]`);
    target?.querySelector<HTMLElement>('input, select')?.focus();
  };

  // A note that goes away takes its button with it: the keyboard carries on at the first field.
  const toStart = () =>
    element.current?.querySelector<HTMLElement>('[data-field="destination"] input')?.focus();
  const replaced = draft.intake?.replaced;
  const restore = () => {
    const earlier = DraftSchema.safeParse(replaced);
    if (!earlier.success) return;
    replace({ ...earlier.data, intake: undefined });
    setOpen(filledSections(earlier.data));
  };

  const chosenPlaces = saved.filter((place) => draft.savedPlaces.includes(place.key)).length;
  const sections: Array<{
    id: SectionId;
    title: string;
    summary: string;
    content: ReactNode;
    /** The field in it that can be refused: the section stays open as long as it is. */
    field?: FieldName;
  }> = [
    {
      id: 'needs',
      field: 'dayEnd',
      title: 'Daily rhythm and needs',
      summary: needsSummary(value),
      content: <DailyNeeds form={form} />,
    },
    {
      id: 'travel',
      field: 'departure',
      title: 'Getting there and away',
      summary: travelSummary(draft),
      content: (
        <Travel
          form={form}
          onImport={() => setImporting(true)}
          note={otherDay && draft.startDate === otherDay.chosen ? otherDay.note : undefined}
        />
      ),
    },
    {
      id: 'stay',
      title: 'Where you are staying',
      summary: staySummary(draft),
      content: <Stay form={form} />,
    },
    {
      id: 'places',
      field: 'mustSee',
      title: 'Must-sees and saved places',
      summary: placesSummary(draft, chosenPlaces),
      content: <MustSees form={form} saved={saved} />,
    },
    {
      id: 'notes',
      field: 'notes',
      title: 'Anything else',
      summary: draft.notes.trim(),
      content: <Notes form={form} />,
    },
  ];

  return (
    <>
      <form
        ref={element}
        onSubmit={submit}
        onKeyDown={(event) => {
          // Next to a list of suggestions Enter means "this place", not "plan it now".
          const { target } = event;
          if (event.key === 'Enter' && target instanceof HTMLInputElement && target.role === 'combobox') {
            event.preventDefault();
          }
        }}
        noValidate
        aria-label="Trip details"
        // Keeps a focused field clear of the button pinned to the bottom of a phone screen.
        className="flex flex-col gap-4 max-md:[&_:is(a,button,input,select,textarea)]:scroll-mb-40"
      >
        {notice}
        {unfinished ? (
          <Callout
            tone="info"
            title={
              unfinished === 'elsewhere'
                ? 'Another tab is planning this trip'
                : 'Your last plan did not finish'
            }
            onDismiss={() => {
              forget();
              toStart();
            }}
          >
            {unfinished === 'elsewhere'
              ? 'It will be under My trips when it is done. For another trip, change the details here.'
              : 'Your details are still here.'}
          </Callout>
        ) : null}
        <IntakeNote
          form={form}
          onAnswer={answer}
          onRestore={
            replaced === undefined
              ? undefined
              : () => {
                  restore();
                  toStart();
                }
          }
          onDismiss={() => {
            change({ intake: undefined });
            toStart();
          }}
        />
        <Group title="Where and when">
          <WhereWhen form={form} />
        </Group>
        <Group title="Who and how much">
          <WhoBudget form={form} />
        </Group>
        <Group title="What you enjoy">
          <Enjoy form={form} />
        </Group>

        <section aria-labelledby={moreId} className="flex flex-col gap-2">
          <h2 id={moreId} className="mt-2 text-heading">
            Add more detail
          </h2>
          <Card className="divide-y divide-border">
            {sections.map((section) => (
              <Collapsible
                key={section.id}
                headingLevel={3}
                title={<SectionTitle title={section.title} summary={section.summary} />}
                open={open.has(section.id) || !!(section.field && errors[section.field])}
                onOpenChange={(next) =>
                  setOpen((current) => {
                    const sets = new Set(current);
                    if (next) sets.add(section.id);
                    else sets.delete(section.id);
                    return sets;
                  })
                }
                className="px-4 sm:px-6"
                triggerClassName="min-h-14"
              >
                {section.content}
              </Collapsible>
            ))}
          </Card>
        </section>

        <div className="rounded-xl bg-muted p-4 text-sm">
          <p className="eyebrow mb-1 text-muted-foreground">Your request</p>
          <p id={summaryId} className="break-words">
            {requestSentence(draft, value)}
          </p>
        </div>

        {unavailable ? (
          <Callout tone="info" title="Planning is not available on this server">
            It has no language model set up, so it cannot write plans. Whoever runs it can add a Gemini API
            key (GEMINI_API_KEY). What you fill in here is kept.
          </Callout>
        ) : null}
        {authRequired && signedOut ? (
          <Callout
            tone="info"
            action={
              <Button size="sm" variant="outline" onClick={() => setSigningIn(true)}>
                Sign in
              </Button>
            }
          >
            This server asks you to sign in before it plans a trip.
          </Callout>
        ) : null}
        {!online ? (
          <Callout tone="warning" live>
            You are offline. Your details are kept; planning needs a connection.
          </Callout>
        ) : null}
        {attempted && Object.keys(errors).length > 0 ? (
          <p className="text-sm font-medium text-danger">Check the highlighted fields above.</p>
        ) : null}

        <div className="max-md:sticky max-md:bottom-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] max-md:z-10 max-md:-mx-4 max-md:border-t max-md:border-border max-md:bg-background/95 max-md:px-4 max-md:py-3 max-md:backdrop-blur-md">
          <Button
            type="submit"
            size="lg"
            fullWidth
            aria-describedby={summaryId}
            disabled={unavailable || !online}
          >
            Plan my trip
          </Button>
        </div>
      </form>
      {importing ? (
        <Suspense fallback={null}>
          <BookingImportDialog open onOpenChange={setImporting} onResult={takeBooking} />
        </Suspense>
      ) : null}
      <AuthDialog open={signingIn} onOpenChange={setSigningIn} />
    </>
  );
}
