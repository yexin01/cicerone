import { CircleCheck, CircleDashed, CircleMinus, TriangleAlert } from 'lucide-react';
import { Button, cn } from '../../../components/ui/index.ts';
import type { CheckLine, CheckStatus } from './report.ts';

const STATUS = {
  passed: { Icon: CircleCheck, tone: 'text-success', label: 'Passed' },
  found: { Icon: TriangleAlert, tone: 'text-warning', label: 'See above' },
  partial: { Icon: CircleDashed, tone: 'text-info', label: 'Partly checked' },
  not_checked: { Icon: CircleMinus, tone: 'text-muted-foreground', label: 'Not checked' },
} satisfies Record<CheckStatus, unknown>;

export function ChecksList({
  lines,
  onOpenBrief,
}: {
  lines: CheckLine[];
  onOpenBrief?: (() => void) | undefined;
}) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {lines.map((line) => {
        const { Icon, tone, label } = STATUS[line.status];
        return (
          <li key={line.id} className="flex gap-2.5 py-2.5">
            <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tone)} />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-semibold">{line.label}</span>
                <span className="text-caption text-muted-foreground">{label}</span>
              </p>
              <p className="break-words text-muted-foreground">{line.detail}</p>
              {line.id === 'holidays' && line.status === 'not_checked' && onOpenBrief ? (
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto min-h-9 p-0 pointer-coarse:min-h-11"
                  onClick={onOpenBrief}
                >
                  Open the brief
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
