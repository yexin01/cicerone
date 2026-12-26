/**
 * The short setup: eight this-or-that picks, pace, budget and must-knows, then what that adds up to.
 * Closing it at any point before the end saves nothing.
 */

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { DIETARY_OPTIONS } from '../../../shared/profile.ts';
import { paceSettings, summarizeProfile } from '../../../shared/personalization.ts';
import type { BudgetStyle, Mobility, Pace } from '../../../shared/schemas.ts';
import {
  Button,
  Dialog,
  Progress,
  RadioGroup,
  ToggleChip,
  cn,
  confirm,
  toast,
} from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { BUDGET_OPTIONS, MOBILITY_OPTIONS, PACE_OPTIONS } from './choices.ts';
import { PAIRS, applyAnswers, startingAnswers, type Answers } from './quiz.ts';

export interface SetupDialogProps {
  /** `first-visit` is offered once; `revisit` is opened from the profile page. */
  mode: 'first-visit' | 'revisit';
  onClose: () => void;
  onPlan?: () => void;
  onProfile?: () => void;
}

const PACE_STEP = PAIRS.length;
const BUDGET_STEP = PACE_STEP + 1;
const NEEDS_STEP = PACE_STEP + 2;
const SUMMARY_STEP = PACE_STEP + 3;
/** Before the first question. */
const WELCOME = -1;

export function SetupDialog({ mode, onClose, onPlan, onProfile }: SetupDialogProps) {
  const [step, setStep] = useState(mode === 'first-visit' ? WELCOME : 0);
  const [started] = useState<Answers>(() => startingAnswers(useProfileStore.getState().profile));
  const [answers, setAnswers] = useState(started);
  const profile = useProfileStore((s) => s.profile);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(step);

  useEffect(() => {
    // the dialog places focus itself when it opens; later steps move it to the new question
    if (step !== firstStep.current) heading.current?.focus();
    firstStep.current = Number.NaN;
  }, [step]);

  // answered somewhere else (another tab, the cloud): do not ask again
  const answeredElsewhere = mode === 'first-visit' && step === WELCOME && profile.onboardingCompleted;
  useEffect(() => {
    if (answeredElsewhere) onClose();
  }, [answeredElsewhere, onClose]);

  const close = () => {
    if (mode === 'first-visit' && step !== SUMMARY_STEP) {
      useProfileStore.getState().completeOnboarding();
      toast.info('Setup skipped. Nothing was saved, and you can do it any time from your profile.');
    }
    onClose();
  };

  /** Escape, the backdrop and the cross are hit by mistake, unlike a button that says "Skip setup". */
  const dismiss = async () => {
    const answered = step !== WELCOME && step !== SUMMARY_STEP && answers !== started;
    const sure =
      !answered ||
      (await confirm({
        title: 'Stop without saving?',
        body: 'Your answers so far are not kept.',
        confirmLabel: 'Discard answers',
        cancelLabel: 'Keep going',
      }));
    if (sure) close();
  };

  const finish = () => {
    const store = useProfileStore.getState();
    store.syncFromStorage();
    const saved = store.updateProfile({
      ...applyAnswers(useProfileStore.getState().profile, answers),
      onboardingCompleted: true,
    });
    if (!saved) {
      toast.error('That could not be saved. Your answers are still here.');
      return;
    }
    setStep(SUMMARY_STEP);
  };

  const next = () => setStep((current) => current + 1);
  const back = () => setStep((current) => current - 1);

  const pick = (pairId: string, side: 0 | 1 | null) => {
    setAnswers((current) => {
      if (side === (current.picks[pairId] ?? null)) return current;
      const picks = { ...current.picks };
      if (side === null) delete picks[pairId];
      else picks[pairId] = side;
      return { ...current, picks };
    });
    next();
  };

  const pair = PAIRS[step];
  const skipAll = (
    <Button variant="ghost" className="mr-auto" onClick={close}>
      Skip setup
    </Button>
  );
  const backButton = step > 0 && (
    <Button variant="outline" onClick={back}>
      Back
    </Button>
  );

  let body: ReactNode;
  let footer: ReactNode;

  if (step === WELCOME) {
    body = (
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-base">
          Answer a few quick questions and the first plan already fits how you like to travel.
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
          <li>About a minute, and you can skip any question</li>
          <li>You can see, change and delete everything on your profile</li>
          <li>No account needed: it is saved in this browser</li>
        </ul>
      </div>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={close}>
          Skip for now
        </Button>
        <Button data-autofocus onClick={next}>
          Start
        </Button>
      </>
    );
  } else if (pair) {
    const chosen = answers.picks[pair.id];
    body = (
      <Step heading={heading} title={pair.question} hint="Pick the one that sounds more like you.">
        <div className="grid gap-3 sm:grid-cols-2">
          {pair.choices.map((choice, side) => (
            <button
              key={choice.label}
              type="button"
              aria-pressed={chosen === side}
              onClick={() => pick(pair.id, side === 0 ? 0 : 1)}
              className={cn(
                'flex min-h-24 items-center gap-4 rounded-xl border p-4 text-left transition-colors',
                'sm:flex-col sm:items-start sm:gap-3',
                chosen === side
                  ? 'border-primary bg-primary-subtle'
                  : 'border-border-strong bg-surface hover:border-foreground/30 hover:bg-muted',
              )}
            >
              <span
                aria-hidden="true"
                className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-accent"
              >
                <choice.icon className="size-6" />
              </span>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-subheading">{choice.label}</span>{' '}
                <span className="text-caption text-muted-foreground">{choice.detail}</span>
              </span>
            </button>
          ))}
        </div>
      </Step>
    );
    footer = (
      <>
        {skipAll}
        {backButton}
        <Button variant="secondary" onClick={() => pick(pair.id, null)}>
          No preference
        </Button>
      </>
    );
  } else if (step === PACE_STEP) {
    body = (
      <Step heading={heading} title="How full should a day be?">
        <RadioGroup<Pace>
          label="Pace"
          hideLabel
          variant="cards"
          options={PACE_OPTIONS.map((option) => {
            const day = paceSettings(option.value);
            return {
              ...option,
              description: `Up to ${day.maxActivitiesPerDay} stops, about ${day.dayStart} to ${day.dayEnd}`,
            };
          })}
          {...(answers.pace ? { value: answers.pace } : {})}
          onValueChange={(pace) => setAnswers((current) => ({ ...current, pace }))}
        />
      </Step>
    );
    footer = (
      <>
        {skipAll}
        {backButton}
        <Button onClick={next}>Next</Button>
      </>
    );
  } else if (step === BUDGET_STEP) {
    body = (
      <Step heading={heading} title="How do you like to spend?">
        <RadioGroup<BudgetStyle>
          label="Budget style"
          hideLabel
          variant="cards"
          options={BUDGET_OPTIONS}
          {...(answers.budgetStyle ? { value: answers.budgetStyle } : {})}
          onValueChange={(budgetStyle) => setAnswers((current) => ({ ...current, budgetStyle }))}
        />
      </Step>
    );
    footer = (
      <>
        {skipAll}
        {backButton}
        <Button onClick={next}>Next</Button>
      </>
    );
  } else if (step === NEEDS_STEP) {
    body = (
      <Step
        heading={heading}
        title="Anything a plan must respect?"
        hint="Leave it all empty if nothing applies."
      >
        <fieldset className="min-w-0">
          <legend className="mb-2 text-sm font-semibold">Food</legend>
          <div className="flex flex-wrap gap-2">
            {DIETARY_OPTIONS.map((option) => (
              <ToggleChip
                key={option.id}
                selected={answers.dietary.includes(option.id)}
                onSelectedChange={(selected) =>
                  setAnswers((current) => ({
                    ...current,
                    dietary: selected
                      ? [...current.dietary, option.id]
                      : current.dietary.filter((id) => id !== option.id),
                  }))
                }
              >
                {option.label}
              </ToggleChip>
            ))}
          </div>
        </fieldset>
        <RadioGroup<Mobility>
          label="Getting around"
          options={MOBILITY_OPTIONS}
          {...(answers.mobility ? { value: answers.mobility } : {})}
          onValueChange={(mobility) => setAnswers((current) => ({ ...current, mobility }))}
        />
        <p className="text-caption text-muted-foreground">
          Plans are built to respect these, but check with each place yourself, especially for allergies and
          step-free access.
        </p>
      </Step>
    );
    footer = (
      <>
        {skipAll}
        {backButton}
        <Button onClick={finish}>Save and finish</Button>
      </>
    );
  } else {
    const chips = summarizeProfile(profile);
    body = (
      <Step heading={heading} title="Here is how Cicerone sees you">
        {chips.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {chips.map((chip) => (
              <li
                key={chip}
                className="rounded-full border border-border bg-surface px-3 py-1.5 text-caption font-semibold"
              >
                {chip}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">Nothing yet, and that is fine. Tell Cicerone as you go.</p>
        )}
        <p className="text-sm text-muted-foreground">Change any of it on your profile, whenever you like.</p>
      </Step>
    );
    footer =
      mode === 'first-visit' ? (
        <>
          <Button variant="outline" onClick={onProfile}>
            See your profile
          </Button>
          <Button onClick={onPlan}>Plan my first trip</Button>
        </>
      ) : (
        <Button onClick={onClose}>Done</Button>
      );
  }

  const asked = step >= 0 && step < SUMMARY_STEP;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void dismiss();
      }}
      title={step === WELCOME ? 'Welcome to Cicerone' : 'Your travel taste'}
      // one row on phones too: three stacked buttons would crowd out the question
      footer={<div className="flex w-full flex-wrap items-center justify-end gap-2">{footer}</div>}
    >
      {asked ? (
        <Progress
          label={`Question ${step + 1} of ${SUMMARY_STEP}`}
          value={step + 1}
          max={SUMMARY_STEP}
          className="mb-4"
        />
      ) : null}
      {body}
    </Dialog>
  );
}

function Step({
  heading,
  title,
  hint,
  children,
}: {
  heading: Ref<HTMLHeadingElement>;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 ref={heading} tabIndex={-1} className="text-heading outline-hidden">
          {title}
        </h3>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}
