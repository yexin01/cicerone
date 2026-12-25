/** For "delete everything": what imports keep on the device and in this tab. */

import { useInboxStore } from './inbox.ts';
import { useImportJobs } from './jobs.ts';

/** Returns the way back. */
export function clearImportData(): () => void {
  // imports being read or awaiting review hold what was pasted, too
  const jobs = useImportJobs.getState().jobs.flatMap((job) => {
    const restore = useImportJobs.getState().discard(job.id);
    // one that was still being read was stopped, and cannot be resumed
    return job.status === 'done' ? [restore] : [];
  });
  const restoreInbox = useInboxStore.getState().clear();
  return () => {
    restoreInbox();
    for (const restore of jobs.reverse()) restore();
  };
}
