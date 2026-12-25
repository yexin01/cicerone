/**
 * `/import`: the inbox on its own, and the share target of the installed app. What was shared is
 * shown first, sent only when the traveler asks, and saved nowhere until they say so. (Anyone can
 * write a link to this page, so opening one must not spend a model call by itself.)
 */

import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useSearch } from 'wouter';
import { PageHeader, Page } from '../../app/layout/Page.tsx';
import { Button, Callout } from '../../components/ui/index.ts';
import { readShareParams, sharedInputs, type SharedContent } from './detect.ts';
import { ImportInbox } from './ImportInbox.tsx';
import { allQueued, PRE_TRIP, useImportJobs } from './jobs.ts';

export function ImportPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const content = useMemo(() => readShareParams(search), [search]);
  const shared = useMemo(() => (Object.keys(content).length > 0 ? sharedInputs(content) : null), [content]);
  const inputs = shared?.inputs ?? [];
  const queued = useImportJobs((s) => inputs.length > 0 && allQueued(s.jobs, PRE_TRIP, inputs));
  /** The jobs of this share, so the address can be cleared once they are dealt with. */
  const started = useRef<string[]>([]);

  // adding what is already there adds nothing: this only finds the jobs of the share again
  const read = () => {
    started.current = useImportJobs.getState().add(PRE_TRIP, inputs).ids;
  };
  // back on this address with its jobs still there
  useEffect(() => {
    if (queued && shared) started.current = useImportJobs.getState().add(PRE_TRIP, shared.inputs).ids;
  }, [queued, shared]);

  // until then a reload offers the share again; afterwards it must not bring back what was dismissed
  useEffect(
    () =>
      useImportJobs.subscribe(({ jobs }) => {
        if (started.current.length === 0) return;
        if (jobs.some((job) => started.current.includes(job.id))) return;
        started.current = [];
        navigate('/import', { replace: true });
      }),
    [navigate],
  );

  return (
    <Page width="narrow">
      <PageHeader
        title="Import places"
        description="Turn a link, a screenshot, a list or a booking into places for a trip."
      />
      {shared ? (
        <Shared
          content={content}
          {...(shared.problem ? { problem: shared.problem } : {})}
          {...(inputs.length > 0 && !queued ? { onRead: read } : {})}
        />
      ) : null}
      <ImportInbox />
    </Page>
  );
}

function Shared({
  content,
  problem,
  onRead,
}: {
  content: SharedContent;
  problem?: string;
  onRead?: () => void;
}) {
  // a link that was refused is already quoted in the problem
  const url = problem ? undefined : content.url;
  const lines = [content.title, url, content.text].filter(
    (line, index, all): line is string => Boolean(line) && all.indexOf(line) === index,
  );
  return (
    <Callout
      tone={problem ? 'warning' : 'info'}
      title="Shared with Cicerone"
      action={
        onRead ? (
          <>
            <Button size="sm" onClick={onRead}>
              Find the places
            </Button>
            <span className="self-center text-muted-foreground">Nothing has been sent yet.</span>
          </>
        ) : null
      }
    >
      {problem ? <p className="break-words">{problem}</p> : null}
      {lines.length > 0 ? (
        <p className="line-clamp-4 wrap-anywhere whitespace-pre-wrap">{lines.join('\n')}</p>
      ) : null}
    </Callout>
  );
}
