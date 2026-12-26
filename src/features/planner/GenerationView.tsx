/**
 * A plan being written. Every step, message and day shown here comes from the server's stream;
 * the run lives in a store, so leaving the page does not stop it.
 */

import { CircleCheck, CircleDashed, CircleMinus, Lightbulb } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, ErrorState, Progress, Spinner, cn, dayColor } from '../../components/ui/index.ts';
import type { ApiError } from '../../lib/api/errors.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useGenerationStore, type GenerateInput, type PlanRun } from '../../lib/stores/generation.ts';
import { waitLabel } from '../../lib/trip/labels.ts';
import type { PlanStage } from '../../../shared/api.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { AuthDialog, useSession } from '../auth/index.ts';

const STAGES: Array<{ id: PlanStage; title: (destination: string) => string; detail: string }> = [
  { id: 'research', title: (d) => `Looking into ${d}`, detail: 'Weather, holidays and travel notes' },
  { id: 'candidates', title: () => 'Collecting places', detail: 'A shortlist that fits what you enjoy' },
  { id: 'draft', title: () => 'Drafting your days', detail: 'Choosing stops and their order' },
  { id: 'verify', title: () => 'Checking every stop', detail: 'Matching places and opening hours' },
  { id: 'routes', title: () => 'Working out how to get around', detail: 'Travel between stops' },
  { id: 'schedule', title: () => 'Fitting the clock', detail: 'Each day around opening hours' },
  { id: 'finalize', title: () => 'Putting it together', detail: 'Totals and last checks' },
];

const TIPS = [
  'You can leave this page. Planning carries on and you will be told when the trip is ready.',
  'Keep this tab open: closing or reloading it stops the planning. On a phone, another app can stop it too.',
  'The plan is a starting point. Change any stop afterwards, and undo if you prefer it as it was.',
  'Diet, pace and mobility saved in your profile apply to every new trip.',
];

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function Steps({ run }: { run: PlanRun<GenerateInput> }) {
  const destination = run.request.input.destination;
  return (
    <ol aria-label="Planning steps" className="flex flex-col">
      {STAGES.map(({ id, title, detail }, index) => {
        const state = run.stages[id];
        const active = state === 'start';
        return (
          <li
            key={id}
            aria-current={active ? 'step' : undefined}
            className="relative flex gap-3 pb-3 last:pb-0"
          >
            {index < STAGES.length - 1 ? (
              <span aria-hidden="true" className="absolute top-6 bottom-0 left-2.5 w-px bg-border" />
            ) : null}
            <span className="flex size-5 shrink-0 items-center justify-center">
              {active ? (
                <Spinner size="sm" />
              ) : state === 'done' ? (
                <CircleCheck aria-hidden="true" className="size-5 text-success" />
              ) : state === 'skipped' ? (
                <CircleMinus aria-hidden="true" className="size-5 text-muted-foreground" />
              ) : (
                <CircleDashed aria-hidden="true" className="size-5 text-muted-foreground" />
              )}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className={cn('text-sm', state ? 'font-semibold' : 'text-muted-foreground')}>
                {title(destination)}
                <span className="sr-only">
                  {active ? ', in progress' : state === 'done' ? ', done' : state ? ', skipped' : ', waiting'}
                </span>
              </span>
              {active ? (
                <span className="text-caption break-words text-muted-foreground">
                  {run.messages.at(-1) ?? detail}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Running({ run }: { run: PlanRun<GenerateInput> }) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(run.startedAt)) / 1000));
  const current = STAGES.find((stage) => stage.id === run.stage);
  const doing = current ? current.title(run.request.input.destination) : 'Starting';
  const { outline } = run;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4 p-4 sm:p-6">
        <div className="flex flex-col gap-1.5">
          <Progress label="Planning progress" value={Math.round(run.progress * 100)} showValue />
          <p className="tabular text-caption text-muted-foreground">{clock(seconds)} so far</p>
        </div>
        <p role="status" className="sr-only">
          {doing}
        </p>
        <Steps run={run} />
        <Button
          variant="outline"
          className="self-start"
          onClick={() => useGenerationStore.getState().cancel()}
        >
          Cancel
        </Button>
      </Card>

      {outline ? (
        <Card as="section" aria-labelledby="outline-title" className="flex flex-col gap-3 p-4 sm:p-6">
          <h2 id="outline-title" className="text-subheading break-words">
            {outline.title || 'Your days so far'}
          </h2>
          <ol className="flex flex-col gap-2 text-sm">
            {outline.days.map((day) => (
              <li key={day.dayNumber} className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  style={{
                    backgroundColor: dayColor(day.dayNumber).bg,
                    color: dayColor(day.dayNumber).fg,
                  }}
                  className="tabular flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                >
                  {day.dayNumber}
                </span>
                <span className="min-w-0 break-words">
                  <span className="font-semibold">
                    <span className="sr-only">Day {day.dayNumber}, </span>
                    {formatDate(day.date, undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                  </span>
                  {day.title ? <span className="text-muted-foreground"> · {day.title}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}

      <div className="flex flex-col gap-2 px-1 text-sm text-muted-foreground">
        <h2 className="eyebrow flex items-center gap-1.5">
          <Lightbulb aria-hidden="true" className="size-3.5" />
          While you wait
        </h2>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {TIPS.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface Explanation {
  title: string;
  message: string;
  /** Asking for the same again can help. */
  retry: boolean;
  /** For whoever is asked to help. */
  details?: string;
}

/** What happened in the traveler's terms, and whether asking again can help. */
function explain(error: ApiError | null, online: boolean, signedIn: boolean): Explanation {
  const code = error?.code;
  if (code === 'llm_not_configured') {
    return {
      title: 'This server cannot write plans yet',
      message:
        'It has no language model set up. If you run it, add a Gemini API key (GEMINI_API_KEY) and restart it.',
      retry: false,
    };
  }
  if (!online) {
    return { title: 'You are offline', message: 'Try again once you are back online.', retry: true };
  }
  if (code === 'unauthorized' && signedIn) {
    return {
      title: 'You are signed in',
      message: 'Try again. If that is refused too, sign out and back in first.',
      retry: true,
    };
  }
  if (error?.status === 400) {
    // the server lists what it could not read by the names of our own fields
    return {
      title: 'The plan could not be made',
      message: 'Something in your details could not be used. Change them and try again.',
      retry: false,
      details: error.message,
    };
  }
  // A failure nobody can explain may well be gone the next time.
  const retry = !error || error.retryable || code === 'internal';
  const title =
    code === 'unauthorized'
      ? 'Sign in to plan this trip'
      : code === 'network'
        ? 'The connection failed'
        : code === 'timeout'
          ? 'That took too long'
          : code === 'rate_limited' && retry
            ? 'Too many plans just now'
            : 'The plan could not be made';
  return { title, message: error?.message ?? 'Something went wrong.', retry };
}

/** Seconds until the server wants to be asked again. It counts from its answer, which ended the run. */
function waitLeft({ error, endedAt }: PlanRun<GenerateInput>, now: Date): number {
  const asked = error?.retryAfterSeconds;
  if (!asked || !endedAt) return 0;
  const passed = Math.max(0, now.getTime() - Date.parse(endedAt)) / 1000;
  return Math.max(0, Math.ceil(asked - passed));
}

function Failed({ run }: { run: PlanRun<GenerateInput> }) {
  const online = useOnlineStatus();
  const signedIn = useSession().status === 'signed-in';
  const now = useNow(1000);
  const [signingIn, setSigningIn] = useState(false);
  const { title, message, retry, details } = explain(run.error, online, signedIn);
  const needsSignIn = online && run.error?.code === 'unauthorized' && !signedIn;
  const wait = waitLeft(run, now);
  // The countdown says it all, and the server's own "try again in 30 seconds" would soon be wrong.
  const counted = online && run.error?.code === 'rate_limited' && !!run.error.retryAfterSeconds;

  // The button that had the focus is gone: bring it to the explanation.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);

  const again = () =>
    void useGenerationStore
      .getState()
      .retry()
      ?.catch(() => {});

  return (
    <div ref={box} tabIndex={-1} className="rounded-xl outline-hidden">
      <ErrorState
        title={title}
        message={
          <>
            {counted ? null : `${message} `}
            {wait > 0 ? (
              // a timer is not read out at every change, unlike the rest of an alert
              <span role="timer">You can try again in {waitLabel(wait)}.</span>
            ) : counted ? (
              'You can try again now.'
            ) : null}
            <span className="mt-2 block">Everything you entered is still there.</span>
          </>
        }
        details={details}
        action={
          <>
            {/* one and the same button, so that the focus is still on it after signing in */}
            {needsSignIn ? (
              <Button onClick={() => setSigningIn(true)}>Sign in</Button>
            ) : retry ? (
              <Button disabled={!online || wait > 0} onClick={again}>
                Try again
              </Button>
            ) : null}
            <Button
              variant={needsSignIn || retry ? 'outline' : 'primary'}
              onClick={() => useGenerationStore.getState().dismiss()}
            >
              Change the details
            </Button>
          </>
        }
      />
      <AuthDialog open={signingIn} onOpenChange={setSigningIn} />
    </div>
  );
}

export function GenerationView({ run }: { run: PlanRun<GenerateInput> }) {
  return run.status === 'failed' ? <Failed run={run} /> : <Running run={run} />;
}
