/**
 * Imports in progress and waiting to be reviewed. Kept in memory outside the components, so that
 * closing a panel neither loses a result nor cancels a read; several run at once without touching
 * each other, and a cancelled one can never deliver.
 */

import { create } from 'zustand';
import type { ImportResponse } from '../../../shared/api.ts';
import { newId } from '../../../shared/id.ts';
import type { LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { importImage, importText, importUrl } from '../../lib/api/endpoints.ts';
import { prepareImage, readTextFile } from './attachments.ts';
import { asLink } from './detect.ts';
import { describeProblem, type Problem } from './problems.ts';

export type JobSource =
  | { kind: 'link'; url: string }
  | { kind: 'text'; text: string; sourceUrl?: string }
  | { kind: 'file'; file: File }
  | { kind: 'image'; file: File };

export interface JobContext {
  destinationHint?: string;
  near?: LatLng;
}

export interface ImportJob {
  id: string;
  /** A trip id, or `inbox` before there is a trip. */
  scope: string;
  source: JobSource;
  context: JobContext;
  /** What this is, in the traveler's words: the address, the first line, the file name. */
  label: string;
  status: 'waiting' | 'reading' | 'done' | 'failed';
  /** An object URL of the picture, shown back while and after it is read. */
  preview?: string;
  /** Said about how a file was cut down before sending. */
  fileNotice?: string;
  result?: ImportResponse;
  /** Order of completion, so that the latest result can be announced. */
  finished?: number;
  problem?: Problem;
  /** What the traveler ticked or unticked, by row; other rows follow the default. */
  choices: Record<number, boolean>;
  /** Places the traveler matched by hand, by row. */
  fixed: Record<number, PlaceSummary>;
}

export const PRE_TRIP = 'inbox';
const MAX_RUNNING = 3;

function labelOf(source: JobSource): string {
  if (source.kind === 'link') return source.url;
  if (source.kind === 'text') {
    const line = source.text.trim().split('\n', 1)[0] ?? '';
    return line.length > 80 ? `${line.slice(0, 79)}…` : line;
  }
  return source.file.name || (source.kind === 'image' ? 'Picture' : 'File');
}

const signature = (source: JobSource): string =>
  source.kind === 'link'
    ? `link:${source.url}`
    : source.kind === 'text'
      ? `text:${source.text}`
      : `${source.kind}:${source.file.name}:${source.file.size}:${source.file.lastModified}`;

/** Whether each of these is already being read, or waits for review. */
export function allQueued(jobs: readonly ImportJob[], scope: string, sources: readonly JobSource[]): boolean {
  const known = new Set(
    jobs.filter((job) => job.scope === scope && job.status !== 'failed').map((job) => signature(job.source)),
  );
  return sources.every((source) => known.has(signature(source)));
}

/** A picture to show back. Only a nicety: where the browser will not make one, there is none. */
function previewOf(file: File): { preview?: string } {
  try {
    return { preview: URL.createObjectURL(file) };
  } catch {
    return {};
  }
}

const controllers = new Map<string, AbortController>();
let completed = 0;
/** Pictures are prepared one at a time: decoding several at once can stall a phone. */
let preparing: Promise<unknown> = Promise.resolve();

interface JobsState {
  jobs: ImportJob[];
  /** `ids` names the job of every source, the ones that were already there included. */
  add: (
    scope: string,
    sources: JobSource[],
    context?: JobContext,
  ) => { added: number; duplicates: number; ids: string[] };
  retry: (id: string) => void;
  /** Stops it if it is running and takes it off the list. Returns how to put a finished one back. */
  discard: (id: string) => () => void;
  choose: (id: string, rows: number[], on: boolean) => void;
  fix: (id: string, row: number, place: PlaceSummary) => void;
  reset: () => void;
}

export const useImportJobs = create<JobsState>()((set, get) => {
  const patch = (id: string, change: (job: ImportJob) => Partial<ImportJob>) =>
    set(({ jobs }) => ({ jobs: jobs.map((job) => (job.id === id ? { ...job, ...change(job) } : job)) }));

  async function send(job: ImportJob, signal: AbortSignal): Promise<ImportResponse> {
    const { source, context } = job;
    if (source.kind === 'link') return importUrl({ url: source.url, ...context }, { signal });
    if (source.kind === 'file') {
      const { text, notice } = await readTextFile(source.file, context.near);
      signal.throwIfAborted();
      if (notice) patch(job.id, () => ({ fileNotice: notice }));
      return importText({ text, ...context }, { signal });
    }
    if (source.kind === 'image') {
      const prepared = preparing.then(() => (signal.aborted ? undefined : prepareImage(source.file)));
      preparing = prepared.catch(() => undefined);
      const image = await prepared;
      signal.throwIfAborted();
      if (!image) throw new DOMException('Cancelled', 'AbortError');
      return importImage({ ...image, ...context }, { signal });
    }
    const response = unmarked(await importText({ text: source.text, ...context }, { signal }));
    const link = source.sourceUrl && asLink(source.sourceUrl);
    if (!link) return response;
    // the words were read, not the page: the link stays as where they came from
    const host = new URL(link).hostname.replace(/^www\./, '');
    return { ...response, item: { ...response.item, source: { url: link, siteName: host } } };
  }

  /** Notes named after their first line lose its list marker: "- Bar Luce", "1. Bar Luce". */
  function unmarked(response: ImportResponse): ImportResponse {
    const { analysis } = response.item;
    const name = analysis?.possibleName.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '');
    if (!analysis || !name || name === analysis.possibleName) return response;
    return { ...response, item: { ...response.item, analysis: { ...analysis, possibleName: name } } };
  }

  async function run(job: ImportJob): Promise<void> {
    const controller = new AbortController();
    controllers.set(job.id, controller);
    const { signal } = controller;
    try {
      const result = await send(job, signal);
      if (!signal.aborted) patch(job.id, () => ({ status: 'done', result, finished: ++completed }));
    } catch (error) {
      if (!signal.aborted) {
        const url = job.source.kind === 'link' ? job.source.url : undefined;
        const problem = describeProblem(error, {
          kind: job.source.kind,
          url,
          online: typeof navigator === 'undefined' || navigator.onLine,
        });
        patch(job.id, () => ({ status: 'failed', problem }));
      }
    } finally {
      // a retry may have started a new request under the same id
      if (controllers.get(job.id) === controller) {
        controllers.delete(job.id);
        pump();
      }
    }
  }

  function pump(): void {
    const { jobs } = get();
    let free = MAX_RUNNING - jobs.filter((job) => job.status === 'reading').length;
    for (const job of jobs) {
      if (free <= 0) return;
      if (job.status !== 'waiting') continue;
      free -= 1;
      patch(job.id, () => ({ status: 'reading' }));
      void run({ ...job, status: 'reading' });
    }
  }

  const release = (job: ImportJob) => {
    if (job.preview && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(job.preview);
  };

  return {
    jobs: [],

    add(scope, sources, context = {}) {
      const known = new Map(
        get()
          .jobs.filter((job) => job.scope === scope && job.status !== 'failed')
          .map((job) => [signature(job.source), job.id]),
      );
      const fresh: ImportJob[] = [];
      const ids: string[] = [];
      let duplicates = 0;
      for (const source of sources) {
        const key = signature(source);
        const existing = known.get(key);
        if (existing) {
          duplicates += 1;
          ids.push(existing);
          continue;
        }
        const id = newId('job');
        known.set(key, id);
        ids.push(id);
        fresh.push({
          id,
          scope,
          source,
          context,
          label: labelOf(source),
          status: 'waiting',
          choices: {},
          fixed: {},
          ...(source.kind === 'image' ? previewOf(source.file) : {}),
        });
      }
      if (fresh.length > 0) {
        // newest first; a failed attempt at the same thing is replaced
        const replaced = new Set(fresh.map((job) => signature(job.source)));
        set(({ jobs }) => ({
          jobs: [
            ...fresh,
            ...jobs.filter(
              (job) =>
                !(job.scope === scope && job.status === 'failed' && replaced.has(signature(job.source))),
            ),
          ],
        }));
        pump();
      }
      return { added: fresh.length, duplicates, ids };
    },

    retry(id) {
      patch(id, () => ({ status: 'waiting', problem: undefined }));
      pump();
    },

    discard(id) {
      const at = get().jobs.findIndex((job) => job.id === id);
      const job = get().jobs[at];
      if (!job) return () => {};
      controllers.get(id)?.abort();
      controllers.delete(id);
      set(({ jobs }) => ({ jobs: jobs.filter((other) => other.id !== id) }));
      pump();
      if (job.status !== 'done') release(job);
      // long enough for the Undo in a toast
      else setTimeout(() => !get().jobs.some((other) => other.id === id) && release(job), 30_000);
      return () =>
        set(({ jobs }) => {
          if (jobs.some((other) => other.id === id)) return { jobs };
          const next = [...jobs];
          next.splice(Math.min(at, next.length), 0, job);
          return { jobs: next };
        });
    },

    choose(id, rows, on) {
      patch(id, (job) => ({
        choices: { ...job.choices, ...Object.fromEntries(rows.map((row) => [row, on])) },
      }));
    },

    fix(id, row, place) {
      patch(id, (job) => ({ fixed: { ...job.fixed, [row]: place } }));
    },

    reset() {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      preparing = Promise.resolve();
      for (const job of get().jobs) release(job);
      set({ jobs: [] });
    },
  };
});

/*
 * Nothing on this list is saved yet, so the browser asks before the page is left, and the app does not
 * reload itself for a new version either (`app/reloadForPage.ts`). A failed read is nothing to keep.
 */
const ask = (event: BeforeUnloadEvent) => event.preventDefault();
useImportJobs.subscribe(({ jobs }) => {
  if (jobs.some((job) => job.status !== 'failed')) window.addEventListener('beforeunload', ask);
  else window.removeEventListener('beforeunload', ask);
});
