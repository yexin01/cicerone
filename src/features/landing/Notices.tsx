/** What the traveler should know before starting: the mode of this server and any plan under way. */

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { Button, Callout, LinkButton, Spinner } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { toApiError, isAbortError } from '../../lib/api/errors.ts';
import { useGeneration, useUnopenedTrip } from '../../lib/stores/generation.ts';
import { openSampleTrip } from './sampleTrip.ts';
import { usePlanningProblem } from './useCanPlan.ts';

function Demo() {
  const [, navigate] = useLocation();
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const open = () => {
    if (controller.current && !controller.current.signal.aborted) return;
    const current = new AbortController();
    controller.current = current;
    setState({ busy: true });
    openSampleTrip(current.signal)
      .then((id) => {
        if (!current.signal.aborted) navigate(`/trip/${id}`);
      })
      .catch((cause: unknown) => {
        const error = toApiError(cause);
        controller.current = null;
        if (!isAbortError(error)) setState({ busy: false, error: error.message });
      });
  };

  return (
    <Callout tone="info">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-64">
          <span className="font-semibold">You are trying the demo.</span> Places, routes and weather are made
          up, and nothing is looked up live.
        </p>
        <Button size="sm" variant="outline" loading={state.busy} onClick={open}>
          Open a sample trip
        </Button>
      </div>
      {state.error ? (
        <p role="alert" className="mt-1 font-medium text-danger">
          {state.error}
        </p>
      ) : null}
    </Callout>
  );
}

export function ModeNotice() {
  const { mode, status } = useCapabilities();
  const problem = usePlanningProblem();
  if (problem === 'offline') {
    return (
      <Callout tone="warning" live title="No connection">
        Your saved trips are here as usual. New plans and ideas need a connection.
      </Callout>
    );
  }
  if (problem === 'no-model') {
    return (
      <Callout tone="warning" title="This server cannot write new plans yet">
        No language model is set up, so describing a trip and getting ideas are switched off. Saved trips
        work. Whoever runs the server can add a Gemini API key (GEMINI_API_KEY).
      </Callout>
    );
  }
  return status === 'ready' && mode === 'demo' ? <Demo /> : null;
}

/** A plan started earlier, still running or waiting to be looked at. */
export function RunNotice() {
  const run = useGeneration();
  const unopened = useUnopenedTrip();
  if (!run || run.status === 'cancelled' || (run.status === 'succeeded' && !unopened)) return null;
  const destination = run.request.input.destination;
  if (run.status === 'running') {
    return (
      <Callout
        tone="info"
        icon={<Spinner size="sm" />}
        title={`Planning ${destination}`}
        action={
          <LinkButton to="/plan" size="sm" variant="outline">
            Watch progress
          </LinkButton>
        }
      />
    );
  }
  const failed = run.status === 'failed';
  return (
    <Callout
      tone={failed ? 'danger' : 'success'}
      title={failed ? `Planning ${destination} did not work` : `Your trip to ${destination} is ready`}
      action={
        <LinkButton to={failed ? '/plan' : `/trip/${unopened}`} size="sm" variant="outline">
          {failed ? 'See why' : 'Open trip'}
        </LinkButton>
      }
    />
  );
}
