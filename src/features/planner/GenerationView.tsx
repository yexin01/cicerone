import { CircleCheck, CircleDashed, CircleMinus } from 'lucide-react';
import { Button, ErrorState, Progress, Spinner } from '../../components/ui/index.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import type { GenerateInput, PlanRun } from '../../lib/stores/generation.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { PlanStage } from '../../../shared/api.ts';

const STAGES: Array<[PlanStage, string]> = [
  ['research', 'Reading up on the destination'],
  ['candidates', 'Finding places'],
  ['draft', 'Drafting the days'],
  ['verify', 'Checking places and opening hours'],
  ['routes', 'Working out travel between stops'],
  ['schedule', 'Fixing the timing'],
  ['finalize', 'Putting it together'],
];

export function GenerationView({ run }: { run: PlanRun<GenerateInput> }) {
  const { cancel, retry, dismiss } = useGenerationStore.getState();
  if (run.status === 'failed') {
    return (
      <ErrorState
        title="The plan could not be made"
        message={run.error?.message ?? 'Something went wrong.'}
        onRetry={() => void retry()?.catch(() => {})}
        action={
          <Button variant="outline" onClick={() => dismiss()}>
            Change the details
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <Progress label="Planning progress" value={Math.round(run.progress * 100)} showValue />
      <p role="status" className="min-h-5 text-sm text-muted-foreground">
        {run.messages.at(-1) ?? 'Starting'}
      </p>
      <ol aria-label="Planning steps" className="flex flex-col gap-2 text-sm">
        {STAGES.map(([stage, label]) => {
          const state = run.stages[stage];
          return (
            <li key={stage} className="flex items-center gap-2.5">
              {state === 'start' ? (
                <Spinner size="sm" />
              ) : state === 'done' ? (
                <CircleCheck aria-hidden="true" className="size-4 text-success" />
              ) : state === 'skipped' ? (
                <CircleMinus aria-hidden="true" className="size-4 text-muted-foreground" />
              ) : (
                <CircleDashed aria-hidden="true" className="size-4 text-muted-foreground" />
              )}
              <span className={state ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
              <span className="sr-only">
                {state === 'start'
                  ? 'in progress'
                  : state === 'done'
                    ? 'done'
                    : state === 'skipped'
                      ? 'skipped'
                      : 'waiting'}
              </span>
            </li>
          );
        })}
      </ol>
      {run.outline ? (
        <section aria-label="Outline" className="flex flex-col gap-2 rounded-xl border border-border p-4">
          <h2 className="text-subheading">{run.outline.title ?? 'Your days'}</h2>
          <ol className="flex flex-col gap-1 text-sm">
            {run.outline.days.map((day) => (
              <li key={day.dayNumber}>
                <span className="font-semibold">
                  Day {day.dayNumber}, {formatDate(day.date)}
                </span>
                {day.title ? <span className="text-muted-foreground">: {day.title}</span> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <Button variant="outline" className="self-start" onClick={() => cancel()}>
        Cancel
      </Button>
    </div>
  );
}
