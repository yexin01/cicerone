/** Way one: say it in your own words and get the planner filled in. */

import { ArrowRight, PenLine } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { Button, Callout, Card, Field, Textarea } from '../../components/ui/index.ts';
import { useParseTrip } from '../../lib/api/queries.ts';
import { getProfileForRequest } from '../../lib/stores/profile.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import { startFromDescription, TEXT_LIMITS, tooLong } from '../planner/index.ts';
import { usePlanningProblem } from './useCanPlan.ts';

const KEY = 'cicerone.landing.v1';
// as much as the planner's notes can hold: that is where the words go when they cannot be read
const MAX = TEXT_LIMITS.notes;

/** What was typed stays through a reload or a detour until it has been turned into a form. */
function readText(): string {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

function keepText(text: string): void {
  try {
    if (text) window.localStorage.setItem(KEY, text);
    else window.localStorage.removeItem(KEY);
  } catch {
    // storage is blocked: the text lives as long as the page
  }
}

export function DescribeCard() {
  const [, navigate] = useLocation();
  const [text, setText] = useState(readText);
  const [empty, setEmpty] = useState(false);
  const parse = useParseTrip({ handlesErrors: true });
  const problem = usePlanningProblem();
  const box = useRef<HTMLTextAreaElement>(null);
  const excess = tooLong(text, MAX);
  const { cancel } = parse;
  useEffect(() => cancel, [cancel]);

  const write = (value: string) => {
    setText(value);
    setEmpty(false);
    keepText(value);
  };

  const toPlanner = () => {
    keepText('');
    navigate('/plan');
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const description = text.trim();
    if (!description || excess) {
      setEmpty(!description);
      box.current?.focus();
      return;
    }
    if (parse.isPending || problem) return;
    parse.mutate(
      { text: description, today: todayInTimeZone(), profile: getProfileForRequest() },
      {
        onSuccess: (response) => {
          startFromDescription(response, description);
          toPlanner();
        },
      },
    );
  };

  // The text is not lost when it cannot be read: it goes along as the notes of the form.
  const useForm = () => {
    startFromDescription({ draft: { notes: text.trim() }, missing: [], questions: [] }, text);
    toPlanner();
  };

  return (
    <Card as="section" aria-labelledby="describe-title" className="flex flex-col gap-3 p-5">
      <h2 id="describe-title" className="flex items-center gap-2 text-subheading">
        <PenLine aria-hidden="true" className="size-4 text-primary" />
        Describe your trip
      </h2>
      <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-3">
        <Field
          label="In your own words"
          hint="Cicerone fills in the planner from this, for you to check."
          error={empty ? 'Describe your trip in a sentence or two.' : excess}
          className="flex-1"
        >
          <Textarea
            ref={box}
            rows={4}
            // the planner opens with what was sent: words added by then would be lost
            readOnly={parse.isPending}
            className="flex-1 read-only:text-muted-foreground"
            placeholder="5 days in Lisbon in May with two kids, we love food and hate queues"
            value={text}
            onChange={(event) => write(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event);
            }}
          />
        </Field>
        {parse.error ? (
          <Callout
            tone="danger"
            live
            title="Could not read that"
            action={
              <Button size="sm" variant="outline" onClick={useForm}>
                Use the form instead
              </Button>
            }
          >
            {parse.error.message}
          </Callout>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            loading={parse.isPending}
            disabled={problem !== null}
            trailingIcon={<ArrowRight aria-hidden="true" className="size-4" />}
          >
            Fill in my trip
          </Button>
          {parse.isPending ? (
            <Button
              variant="ghost"
              onClick={() => {
                parse.cancel();
                // the button goes away with the request
                box.current?.focus();
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
