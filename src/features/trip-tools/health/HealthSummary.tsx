import type { Ref } from 'react';
import { cn } from '../../../components/ui/index.ts';
import type { Verdict } from './report.ts';

const RADIUS = 27;
const LENGTH = 2 * Math.PI * RADIUS;

/** The score is only coloured as good news when everything that matters was checked. */
function arcColor(score: number, complete: boolean): string {
  if (score < 70) return 'stroke-danger';
  if (score < 90) return 'stroke-warning';
  return complete ? 'stroke-success' : 'stroke-muted-foreground';
}

const HEADLINES: Record<Verdict['tone'], string> = {
  success: 'text-success',
  warning: 'text-foreground',
  danger: 'text-foreground',
  neutral: 'text-foreground',
};

export function HealthSummary({
  score,
  verdict,
  ref,
}: {
  score: number;
  verdict: Verdict;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <section ref={ref} tabIndex={-1} aria-label="Summary" className="flex items-center gap-4 rounded-lg">
      <div className="relative size-18 shrink-0">
        <svg viewBox="0 0 64 64" aria-hidden="true" className="size-full -rotate-90">
          <circle cx="32" cy="32" r={RADIUS} fill="none" strokeWidth="6" className="stroke-muted" />
          <circle
            cx="32"
            cy="32"
            r={RADIUS}
            fill="none"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${(score / 100) * LENGTH} ${LENGTH}`}
            className={cn('transition-[stroke-dasharray]', arcColor(score, verdict.complete))}
          />
        </svg>
        <span className="tabular absolute inset-0 flex items-center justify-center text-heading">
          <span className="sr-only">Health score </span>
          {score}
          <span className="sr-only"> out of 100</span>
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className={cn('text-subheading text-balance', HEADLINES[verdict.tone])}>{verdict.headline}</p>
        {verdict.detail ? <p className="text-muted-foreground">{verdict.detail}</p> : null}
      </div>
    </section>
  );
}
