import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import { Button, Callout } from '../../components/ui/index.ts';
import { useGeneration, useGenerationStore, useUnopenedTrip } from '../../lib/stores/generation.ts';
import { loadDraft } from './draft.ts';
import { GenerationView } from './GenerationView.tsx';
import { PlannerForm } from './PlannerForm.tsx';

export function PlannerPage() {
  const run = useGeneration();
  const unopened = useUnopenedTrip();
  const [, navigate] = useLocation();
  // A plan that finished while the traveler was elsewhere waits to be opened; one that finishes
  // while they watch opens by itself.
  const [waiting] = useState(() => {
    const { generation } = useGenerationStore.getState();
    return generation?.status === 'succeeded' ? generation.tripId : null;
  });
  const succeeded = run?.status === 'succeeded';
  const finishedBefore = succeeded && run.tripId === waiting;
  const tripId = run?.tripId;
  const opened = useRef<string | null>(null);

  useEffect(() => {
    if (!succeeded || finishedBefore || !tripId || opened.current === tripId) return;
    opened.current = tripId;
    navigate(`/trip/${tripId}`);
    useGenerationStore.getState().dismiss();
  }, [succeeded, finishedBefore, tripId, navigate]);

  // Until the new trip opens, the steps stay on screen rather than flashing back to the form.
  const planning = run?.status === 'running' || run?.status === 'failed' || (succeeded && !finishedBefore);

  // Keep the keyboard and screen reader with the view that just appeared.
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(planning);
  useEffect(() => {
    if (shown.current === planning) return;
    shown.current = planning;
    top.current?.querySelector('h1')?.focus();
    window.scrollTo(0, 0);
  }, [planning]);

  const open = () => {
    if (!tripId) return;
    navigate(`/trip/${tripId}`);
    useGenerationStore.getState().dismiss();
  };

  // the notice takes its close button with it
  const dismiss = () => {
    useGenerationStore.getState().dismiss();
    top.current?.querySelector('h1')?.focus();
  };

  const notice =
    finishedBefore && unopened ? (
      <Callout
        tone="success"
        title="Your last plan is ready"
        action={
          <Button size="sm" onClick={open}>
            Open trip
          </Button>
        }
        onDismiss={dismiss}
      >
        You can also find it under My trips.
      </Callout>
    ) : run?.status === 'cancelled' ? (
      <Callout tone="info" live onDismiss={dismiss}>
        Planning cancelled. Nothing was saved, and your details are still here.
      </Callout>
    ) : undefined;

  return (
    <Page width="narrow">
      <div ref={top}>
        <PageHeader
          title={
            !planning
              ? 'Plan your trip'
              : run.status === 'failed'
                ? `${run.request.input.destination} is not planned yet`
                : `Planning ${run.request.input.destination}`
          }
          description={
            planning
              ? run.status === 'failed'
                ? undefined
                : 'This can take a minute or two.'
              : 'Only the destination is required. Everything else has a sensible start you can change.'
          }
        />
      </div>
      {planning ? (
        <>
          {/* filled in from the start page while this plan was being written */}
          {run.status === 'running' && loadDraft().intake ? (
            <Callout tone="info">
              One plan at a time. The details you just filled in are kept and will be here when this one is
              done.
            </Callout>
          ) : null}
          <GenerationView run={run} />
        </>
      ) : (
        <PlannerForm notice={notice} />
      )}
    </Page>
  );
}
