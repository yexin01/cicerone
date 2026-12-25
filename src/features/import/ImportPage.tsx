/**
 * `/import`: the inbox on its own, and the share target of the installed app. What was shared is
 * shown as it is read, and is saved nowhere until the traveler says so.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useSearch } from 'wouter';
import { PageHeader, Page } from '../../app/layout/Page.tsx';
import { Callout } from '../../components/ui/index.ts';
import { readShareParams, sharedInputs, type SharedContent } from './detect.ts';
import { ImportInbox } from './ImportInbox.tsx';
import { PRE_TRIP, useImportJobs } from './jobs.ts';

export function ImportPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const content = useMemo(() => readShareParams(search), [search]);
  const shared = Object.keys(content).length > 0 ? sharedInputs(content) : null;
  /** The jobs this share started, so the address can be cleared once they are dealt with. */
  const started = useRef<string[]>([]);

  // reading the same share again adds nothing: the job is already there
  useEffect(() => {
    started.current = useImportJobs.getState().add(PRE_TRIP, sharedInputs(content).inputs).ids;
  }, [content]);

  // until then a reload reads the share again; afterwards it must not bring back what was dismissed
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
      {shared ? <Shared content={content} {...(shared.problem ? { problem: shared.problem } : {})} /> : null}
      <ImportInbox />
    </Page>
  );
}

function Shared({ content, problem }: { content: SharedContent; problem?: string }) {
  // a link that was refused is already quoted in the problem
  const url = problem ? undefined : content.url;
  const lines = [content.title, url, content.text].filter(
    (line, index, all): line is string => Boolean(line) && all.indexOf(line) === index,
  );
  return (
    <Callout tone={problem ? 'warning' : 'info'} title="Shared with Cicerone">
      {problem ? <p className="break-words">{problem}</p> : null}
      {lines.length > 0 ? (
        <p className="line-clamp-4 wrap-anywhere whitespace-pre-wrap">{lines.join('\n')}</p>
      ) : null}
    </Callout>
  );
}
