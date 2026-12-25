import { Button, Callout } from '../../../components/ui/index.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { formatStay } from '../dates.ts';
import type { IntakeField } from '../model.ts';
import type { FormApi } from './formApi.ts';

/** What the form assumes while a question is still open. */
function assumed(field: IntakeField, { value, draft }: FormApi): string {
  if (field === 'startDate') return `Set to ${formatStay(value.startDate, 1)} for now.`;
  if (field === 'durationDays') return `Set to ${countLabel(draft.days, 'day')} for now.`;
  if (field === 'travelers') return `Set to ${countLabel(value.travelers, 'traveler')} for now.`;
  return '';
}

const NAMES: Record<IntakeField, string> = {
  destination: 'destination',
  startDate: 'start date',
  durationDays: 'number of days',
  travelers: 'number of travelers',
};

/** Explains a form that was filled in for the traveler, with the few things still worth asking. */
export function IntakeNote({
  form,
  onAnswer,
  onRestore,
  onDismiss,
}: {
  form: FormApi;
  onAnswer: (field: IntakeField) => void;
  onRestore: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const { intake, destination } = form.draft;
  if (!intake) return null;
  return (
    <Callout
      tone="info"
      title={
        intake.source === 'describe'
          ? 'Filled in from your description. Check it, then plan.'
          : `Filled in from your idea: ${destination.name || 'your destination'}`
      }
      onDismiss={onDismiss}
      {...(onRestore
        ? {
            action: (
              <Button size="sm" variant="outline" onClick={onRestore}>
                Restore my earlier details
              </Button>
            ),
          }
        : {})}
    >
      {intake.open.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {intake.open.map(({ field, question }) => (
            <li key={field} className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{question}</span>
              <span className="text-muted-foreground">{assumed(field, form)}</span>
              <button
                type="button"
                aria-label={`Answer: ${NAMES[field]}`}
                onClick={() => onAnswer(field)}
                className="min-h-6 rounded-sm font-semibold text-primary underline pointer-coarse:min-h-11"
              >
                Answer
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          Change anything you like below.
          {intake.source === 'idea' && form.draft.budget
            ? ' Check the budget: it should cover food, sights and getting around, without the journey there or your stay.'
            : ''}
        </p>
      )}
    </Callout>
  );
}
