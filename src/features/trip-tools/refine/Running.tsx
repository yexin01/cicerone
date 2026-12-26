/** The steps the server says it is taking. */

import { CircleCheck, CircleDashed, CircleMinus } from 'lucide-react';
import { useRef } from 'react';
import { Button, Progress, Spinner, cn } from '../../../components/ui/index.ts';
import type { PlanRun, RefineInput } from '../../../lib/stores/generation.ts';
import type { PlanStage } from '../../../../shared/api.ts';
import { useClaimFocus } from '../shared/focus.ts';

const STAGES: Array<[PlanStage, string]> = [
  ['draft', 'Working out what to change'],
  ['verify', 'Checking the new stops'],
  ['research', 'Checking opening hours'],
  ['schedule', 'Re-timing'],
  ['routes', 'Updating travel times'],
  ['finalize', 'Saving the changes'],
];
/** An empty day has nothing to change yet. */
const PLANNING: typeof STAGES = [['draft', 'Choosing the stops'], ...STAGES.slice(1)];

/** The server opens each step with its name, which is on the screen already. */
const isNews = (message: string) => !STAGES.some(([, title]) => message.startsWith(title));

export function Running({
  run,
  unplanned,
  onCancel,
}: {
  run: PlanRun<RefineInput>;
  unplanned: boolean;
  onCancel: () => void;
}) {
  const label = unplanned ? 'Planning' : 'Re-planning';
  const steps = unplanned ? PLANNING : STAGES;
  const current = steps.find(([id]) => id === run.stage);
  const message = run.messages.at(-1);
  const cancel = useRef<HTMLButtonElement>(null);
  useClaimFocus(cancel);
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="rounded-lg bg-muted p-3 break-words">“{run.request.instruction}”</p>
      <Progress label={label} value={Math.round(run.progress * 100)} showValue />
      <p role="status" className="sr-only">
        {current ? current[1] : 'Starting'}
      </p>
      <ol aria-label={`${label} steps`} className="flex flex-col gap-2">
        {steps.map(([id, title]) => {
          const state = run.stages[id];
          const active = state === 'start';
          return (
            <li key={id} aria-current={active ? 'step' : undefined} className="flex items-start gap-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center">
                {active ? (
                  <Spinner size="sm" />
                ) : state === 'done' ? (
                  <CircleCheck aria-hidden="true" className="size-4.5 text-success" />
                ) : state === 'skipped' ? (
                  <CircleMinus aria-hidden="true" className="size-4.5 text-muted-foreground" />
                ) : (
                  <CircleDashed aria-hidden="true" className="size-4.5 text-muted-foreground" />
                )}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className={cn(state ? 'font-semibold' : 'text-muted-foreground')}>
                  {title}
                  <span className="sr-only">
                    {active
                      ? ', in progress'
                      : state === 'done'
                        ? ', done'
                        : state
                          ? ', skipped'
                          : ', waiting'}
                  </span>
                </span>
                {active && message && isNews(message) ? (
                  <span className="text-caption break-words text-muted-foreground">{message}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="text-caption text-muted-foreground">
        Your plan changes only when the work is done. Closing this stops it.
      </p>
      <Button ref={cancel} variant="outline" className="self-start" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
