import { CircleAlert, Info, TriangleAlert, Wrench } from 'lucide-react';
import { Button, cn } from '../../../components/ui/index.ts';
import type { ActivityWarning } from '../../../../shared/schemas.ts';
import type { CardFix } from '../model/warnings.ts';

const LOOK = {
  error: {
    icon: CircleAlert,
    box: 'border-danger/40 bg-danger-subtle',
    tone: 'text-danger',
    word: 'Problem',
  },
  warn: {
    icon: TriangleAlert,
    box: 'border-warning/40 bg-warning-subtle',
    tone: 'text-warning',
    word: 'Check',
  },
  info: { icon: Info, box: 'border-border bg-muted/60', tone: 'text-muted-foreground', word: 'Note' },
} as const;

export interface WarningNoticeProps {
  warning: ActivityWarning;
  fix?: CardFix | undefined;
  onFix?: (fix: CardFix) => void;
}

export function WarningNotice({ warning, fix, onFix }: WarningNoticeProps) {
  const look = LOOK[warning.severity];
  const Icon = look.icon;
  return (
    <div className={cn('flex flex-col gap-2 rounded-lg border p-2.5 text-caption', look.box)}>
      <p className="flex items-start gap-2">
        <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', look.tone)} />
        <span className="min-w-0 break-words">
          <span className="sr-only">{look.word}: </span>
          {warning.message}
        </span>
      </p>
      {fix && onFix ? (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          leadingIcon={<Wrench aria-hidden="true" />}
          onClick={() => onFix(fix)}
        >
          {fix.text}
        </Button>
      ) : null}
    </div>
  );
}
