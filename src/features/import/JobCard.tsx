/** One import on its way: waiting, being read, gone wrong, or ready to review. */

import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Button, Callout, Card, Spinner } from '../../components/ui/index.ts';
import { AuthDialog } from '../auth/index.ts';
import { useImportJobs, type ImportJob } from './jobs.ts';
import { platformNote } from './platforms.ts';
import { ReviewCard, type ReviewCardProps } from './ReviewCard.tsx';

type JobCardProps = Omit<ReviewCardProps, 'job'> & { job: ImportJob };

export function JobCard(props: JobCardProps) {
  const { job } = props;
  if (job.status === 'done') return <ReviewCard {...props} />;
  if (job.status === 'failed') return <Failed {...props} />;
  return <Reading job={job} />;
}

function Reading({ job }: { job: ImportJob }) {
  const discard = useImportJobs((state) => state.discard);
  const waiting = job.status === 'waiting';
  const hint = job.source.kind === 'link' ? platformNote(job.source.url)?.message : undefined;
  return (
    <Card as="section" aria-label={`Import: ${job.label}`} className="flex flex-col gap-2 p-4">
      <div className="flex min-w-0 items-center gap-3">
        {job.preview ? (
          <img src={job.preview} alt="" className="size-12 shrink-0 rounded-md object-cover" />
        ) : null}
        <div role="status" className="flex min-w-0 flex-1 items-center gap-2.5">
          {waiting ? null : <Spinner size="sm" />}
          <span className="min-w-0">
            <span className="block font-semibold">{waiting ? 'Waiting its turn' : 'Reading'}</span>
            <span className="block truncate text-caption text-muted-foreground">{job.label}</span>
          </span>
        </div>
        <Button size="sm" variant="ghost" aria-label={`Cancel ${job.label}`} onClick={() => discard(job.id)}>
          Cancel
        </Button>
      </div>
      {!waiting && hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

function Failed({ job, onPasteText, onAddFiles }: JobCardProps) {
  const { retry, discard } = useImportJobs.getState();
  const [signIn, setSignIn] = useState(false);
  const { problem } = job;
  if (!problem) return null;
  return (
    <Card as="section" aria-label={`Import: ${job.label}`} className="flex flex-col gap-2 p-3">
      <p className="truncate px-1 text-caption text-muted-foreground">{job.label}</p>
      <Callout
        tone="danger"
        live
        title={problem.title}
        onDismiss={() => discard(job.id)}
        action={
          problem.actions.length > 0 ? (
            <>
              {problem.actions.includes('retry') ? (
                <Button
                  size="sm"
                  variant="outline"
                  leadingIcon={<RotateCcw aria-hidden="true" className="size-4" />}
                  onClick={() => retry(job.id)}
                >
                  Try again
                </Button>
              ) : null}
              {problem.actions.includes('paste') ? (
                <Button size="sm" variant="outline" onClick={onPasteText}>
                  Paste the text instead
                </Button>
              ) : null}
              {problem.actions.includes('screenshot') ? (
                <Button size="sm" variant="outline" onClick={onAddFiles}>
                  Add a screenshot
                </Button>
              ) : null}
              {problem.actions.includes('signin') ? (
                <Button size="sm" onClick={() => setSignIn(true)}>
                  Sign in
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {problem.message}
      </Callout>
      {signIn ? <AuthDialog open onOpenChange={setSignIn} /> : null}
    </Card>
  );
}
