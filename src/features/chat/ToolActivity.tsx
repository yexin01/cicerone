import { Check, ChevronDown, CircleSlash, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../components/ui/cn.ts';
import { Spinner } from '../../components/ui/index.ts';
import type { ToolPart } from './thread.ts';

function StepIcon({ status }: { status: ToolPart['status'] }) {
  if (status === 'running') return <Spinner size="sm" />;
  if (status === 'done') return <Check aria-hidden="true" className="size-3.5 text-success" />;
  if (status === 'error') return <TriangleAlert aria-hidden="true" className="size-3.5 text-warning" />;
  return <CircleSlash aria-hidden="true" className="size-3.5 text-muted-foreground" />;
}

const STATE: Record<ToolPart['status'], string> = {
  running: 'in progress',
  done: 'done',
  error: 'failed',
  stopped: 'not finished',
};

function Steps({ steps }: { steps: ToolPart[] }) {
  return (
    <ul aria-label="What Cicerone did" className="flex flex-col gap-1">
      {steps.map((step) => (
        <li key={step.id} className="flex items-start gap-2 text-caption text-muted-foreground">
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
            <StepIcon status={step.status} />
          </span>
          <span className="min-w-0 break-words">
            {step.label}
            {step.summary ? ` · ${step.summary}` : ''}
            <span className="sr-only"> ({STATE[step.status]})</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the agent is doing, a line per step; several finished steps fold into one. */
export function ToolActivity({ steps }: { steps: ToolPart[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 1 || steps.some((step) => step.status === 'running')) return <Steps steps={steps} />;

  const failed = steps.filter((step) => step.status === 'error').length;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="touch-target relative flex w-fit items-center gap-2 rounded-md text-caption text-muted-foreground hover:text-foreground"
      >
        <span className="flex size-4 items-center justify-center">
          <StepIcon status={failed === steps.length ? 'error' : 'done'} />
        </span>
        {steps.length} steps{failed > 0 ? `, ${failed} failed` : ''}
        <ChevronDown
          aria-hidden="true"
          className={cn('size-3.5 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open ? <Steps steps={steps} /> : null}
    </div>
  );
}
